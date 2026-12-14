// 테스트용 D1 셰임. `node:sqlite` 위에 Cloudflare D1 의 호출 규약을 얹는다.
//
// 왜 가짜 객체가 아니라 **진짜 SQL** 인가: 예전 가짜 KV 는 Map 이라 "즉시 일관적이고 절대 실패하지
// 않는" 저장소였고, 그래서 12개가 통과하는데도 라이브에서 남의 단어 개수가 새어 나갔다(함정 50).
// D1 로 옮기면서 재려는 것이 바로 **제약·트랜잭션·changes 카운트**라, 그걸 흉내내면 아무것도 안 잰다.
// sqlite 를 그대로 쓰면 외래키 CASCADE 도 UNIQUE 충돌도 진짜로 일어난다.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const SCHEMA = readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8");
// 삭제 표식 저장소는 **다른 데이터베이스**다. 셰임에서도 인스턴스를 갈라 둔다 —
// 같은 sqlite 에 두면 「주 D1 을 되돌려도 표식은 남는다」가 테스트에서 저절로 참이 되어,
// 재려던 성질을 아무것도 재지 못한다.
const LEDGER_SCHEMA = readFileSync(new URL("../worker/ledger-schema.sql", import.meta.url), "utf8");

// D1 은 `?` 와 `?1` 을 둘 다 받는다. node:sqlite 도 그렇지만, 이름 있는 자리와 익명 자리를
// 섞으면 바인딩 규칙이 갈린다 — worker 코드가 쓰는 두 형태를 그대로 통과시키는지 여기서 확인된다.
class Stmt {
  constructor(db, sql) { this.db = db; this.sql = sql; this.args = []; }
  bind(...args) { this.args = args; return this; }
  #prep() { return this.db.prepare(this.sql); }
  async first(col) {
    const row = this.#prep().get(...this.args);
    if (!row) return null;
    return col === undefined ? row : row[col];
  }
  async all() {
    return { results: this.#prep().all(...this.args), success: true };
  }
  async run() {
    const r = this.#prep().run(...this.args);
    // D1 은 `meta.changes` 로 몇 줄이 바뀌었는지 말한다. worker 가 이 값으로
    // "받은 요청이 아니에요"·"친구가 아니에요"를 판정하므로 모양이 같아야 한다.
    return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export const makeD1 = () => makeDb(SCHEMA);
// 주 D1 과 **완전히 분리된** 두 번째 인스턴스.
export const makeLedger = () => makeDb(LEDGER_SCHEMA);

function makeDb(schema) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");   // ⚠️ 켜지 않으면 CASCADE 가 조용히 안 돈다
  db.exec(schema);
  // ⚠️ **쓰기를 한 줄로 세운다.** SQLite 도 D1 도 쓰기 트랜잭션은 한 번에 하나다.
  //    전에는 이게 없어서 요청 두 개가 겹치면 `batch` 안에서 `batch` 가 시작돼
  //    "cannot start a transaction within a transaction" 으로 죽었다 — 그래서 **동시 요청을
  //    재는 테스트를 아예 쓸 수 없었고**, 초대 코드 경합 같은 것이 테스트 밖에 남았다.
  //    이건 흉내가 아니라 D1 의 실제 성질(단일 라이터)을 셰임에 들여온 것이다.
  let queue = Promise.resolve();
  return {
    prepare: (sql) => new Stmt(db, sql),
    // D1 의 batch 는 **하나의 트랜잭션**이다. 중간에 실패하면 앞의 것도 되돌아간다 —
    // 이 성질을 재는 테스트가 있으므로 흉내가 아니라 실제 트랜잭션으로 돌린다.
    batch: (stmts) => {
      const run = queue.then(async () => {
        db.exec("BEGIN");
        try {
          const out = [];
          for (const s of stmts) out.push(await s.run());
          db.exec("COMMIT");
          return out;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      });
      queue = run.then(() => {}, () => {});   // 실패해도 뒤 차례는 돈다
      return run;
    },
    _db: db,
  };
}

// 요청마다 네트워크 왕복이 있는 D1 을 흉내낸다. 셰임은 동기라 "읽고 나서 쓰는" 창이 **0 에 가깝고**,
// 그래서 동시 요청 두 개가 실제로는 겹치는데 테스트에서는 안 겹친다.
// 경합을 재는 블록에서만 씌운다 — 전부에 씌우면 테스트가 느려지기만 한다.
export function withLatency(d1, ms = 3) {
  const tick = () => new Promise((r) => setTimeout(r, ms));
  const wrap = (s) => ({
    _stmt: s,
    bind: (...a) => { s.bind(...a); return wrap(s); },
    first: async (c) => { await tick(); return s.first(c); },
    all: async () => { await tick(); return s.all(); },
    run: async () => { await tick(); return s.run(); },
  });
  return {
    _db: d1._db,
    prepare: (sql) => wrap(d1.prepare(sql)),
    // 지연은 트랜잭션 **앞**에만 넣는다. 안에 넣으면 열린 트랜잭션이 매크로태스크 동안
    // 붙들려서, 재는 것이 경합이 아니라 셰임의 잠금이 된다.
    batch: async (stmts) => { await tick(); return d1.batch(stmts.map((s) => s._stmt || s)); },
  };
}

// 테스트는 **동기화된 배포**에서 시작한다. 운영에서 이 일을 하는 것은 전환 프로토콜
// (`worker/ops.js` 의 `setMode`/`resumeTransition`)이고, 여기서는 그 결과 상태만 만든다.
// ⚠️ 새로 만든 두 스키마는 일부러 어긋나 있다(ledger `maintenance.epoch = 1` · 주 D1
//    `write_fence.epoch = 0`). 그 어긋남이 곧 fail-closed 이고, 맞추는 것은 운영자의 명령이다.
//    테스트가 이 한 줄을 부르지 않으면 모든 사용자 데이터 접근이 503 이 된다 — 그것이 정상이다.
export const syncFenceForTest = (DB, LEDGER) => {
  const e = LEDGER._db.prepare("SELECT epoch FROM maintenance WHERE id = 1").get().epoch;
  DB._db.prepare("UPDATE write_fence SET epoch = ? WHERE id = 1").run(e);
};

// 테스트에서 주 D1 을 만질 때는 **운영과 같은 경로**를 지난다: lease 를 따고, fence 를 지나고,
// 끝나면 푼다. 이 우회로를 만들지 않고 raw env 를 그대로 넘기면 `{FENCE}` 가 SQL 로 나가
// 그 자리에서 죽는다 — 그 시끄러운 실패가 방어의 일부다.
// ⚠️ **fence 를 건너뛰는 헬퍼를 만들지 않는다.** 만드는 순간 테스트는 운영이 밟지 않는
//    경로를 재게 되고, 그러면 재려던 것을 아무것도 못 잰다.
export async function asRequest(env, fn) {
  const { acquireLease, releaseLease } = await import("../worker/ledger.js");
  const { withFence } = await import("../worker/fence.js");
  const lease = await acquireLease(env);
  if (!lease) throw new Error("asRequest: lease 를 못 땄다 — 게이트가 닫혀 있거나 전환 중이다");
  try { return await fn(withFence(env, lease), lease); }
  finally { await releaseLease(env, lease); }
}

// 가짜 자물쇠(계획서 §10) — 잡기에서 사본 행을 미리 적고(옛 insertPending 기대 그대로), 풀기에서 실패 · 중단
// 기록을 적는다. 진짜 자물쇠 문장은 test-ops-race(진짜 장부)와 통합 시험이 잰다.
export function fakeBarrier(inv, { epoch = 7, lostAt = null, releaseFails = false } = {}) {
  const log = [];
  return {
    log,
    async acquire({ owner, pre }) {
      log.push("acquire");
      try { await inv.insertPending(owner, pre.snapshotAt, epoch, pre.fingerprint); }
      catch { return { ok: false, code: "ledger_error" }; }
      return { ok: true, generation: 1, drained: true };
    },
    async release(mine, rec) {
      log.push(rec ? `release:${rec.to}` : "release");
      if (releaseFails) return { ok: false, code: "ledger_error" };
      if (rec) await inv[rec.to === "failed" ? "fail" : "abort"](mine.owner, rec.code);
      return { ok: true };
    },
    async isMine() { log.push("isMine"); return lostAt === null || --lostAt > 0; },
  };
}
