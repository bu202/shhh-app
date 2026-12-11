// 마이그레이션 검증. `node scripts/test-migrations.mjs`
//
// 재는 것은 하나다: **`migrations/` 를 순서대로 돌린 DB 와 `worker/schema.sql` 로 만든 DB 가
// 같은 모양인가.** 두 곳에 스키마가 있으면 언젠가 갈라지는데, 갈라진 걸 알아채는 자리가
// 하필 원격 DB 라서 그때는 이미 늦다. 여기서 갈라지면 테스트가 실패한다.
//
// 이력을 흉내내지 않고 **진짜 sqlite** 에 진짜 SQL 을 돌린다(_d1.mjs 와 같은 이유) —
// ALTER 로 더한 컬럼이 실제로 어디에 붙는지, 유니크 인덱스가 실제로 무엇을 막는지는
// 흉내로는 안 나온다.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIG_DIR = path.join(ROOT, "migrations");

export const migrationFiles = () =>
  readdirSync(MIG_DIR).filter((f) => f.endsWith(".sql")).sort();

// 스키마의 "모양". 테이블별 컬럼과 인덱스만 본다 — CREATE 문 원문을 비교하면
// ALTER 로 더한 컬럼과 처음부터 적힌 컬럼이 글자로는 달라서, 같은 스키마인데 실패한다.
function shape(db) {
  const out = {};
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  for (const { name } of tables) {
    const cols = db.prepare(`PRAGMA table_info(${name})`).all()
      .map((c) => `${c.name}:${c.type}${c.notnull ? " NOT NULL" : ""}${c.pk ? " PK" + c.pk : ""}`).sort();
    const idx = db.prepare(`PRAGMA index_list(${name})`).all()
      .filter((i) => i.origin !== "pk")   // 기본키 자동 인덱스는 위 컬럼 정보에 이미 나온다
      .map((i) => {
        const on = db.prepare(`PRAGMA index_info(${i.name})`).all().map((c) => c.name).join(",");
        return `${i.name}(${on})${i.unique ? " UNIQUE" : ""}`;
      }).sort();
    out[name] = { cols, idx };
  }
  return out;
}

function fresh(sqlTexts) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const sql of sqlTexts) db.exec(sql);
  return db;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const files = migrationFiles();
  assert.ok(files.length >= 2, "migrations/ 에 파일이 없다");

  // 1. 번호가 겹치지 않고 이어진다. 겹치면 어느 것이 먼저인지 사람마다 다르게 읽는다.
  const nums = files.map((f) => f.slice(0, 4));
  assert.equal(new Set(nums).size, nums.length, "마이그레이션 번호가 겹친다: " + files.join(", "));

  // 2. 순서대로 돌린 결과 == schema.sql 의 결과.
  const migrated = fresh(files.map((f) => readFileSync(path.join(MIG_DIR, f), "utf8")));
  const declared = fresh([readFileSync(path.join(ROOT, "worker/schema.sql"), "utf8")]);
  assert.deepEqual(shape(migrated), shape(declared),
    "migrations/ 를 다 돌린 모양과 worker/schema.sql 이 다르다 — 둘 중 하나가 뒤처졌다");

  // 3. 다시 돌려도 안전한가. 이전이 중간에 죽었을 때 이어서 돌릴 수 있어야 한다.
  //    (0002 의 ALTER 는 두 번 돌면 실패하는 것이 정상이다 — D1 이 적용 이력을 들고 있어
  //     같은 파일을 두 번 돌리지 않기 때문이다. 여기서는 **0001 만** 재실행을 보장한다.)
  const again = fresh([readFileSync(path.join(MIG_DIR, files[0]), "utf8"),
                       readFileSync(path.join(MIG_DIR, files[0]), "utf8")]);
  assert.ok(shape(again).users, "0001 을 두 번 돌리면 깨진다");

  // 4. **이전의 목적이 실제로 이뤄졌는지.** 유니크 인덱스가 없으면 위 비교가 통과해도 소용없다.
  assert.throws(() => {
    migrated.exec("INSERT INTO users (id,provider,provider_subject,session_version,created_at) VALUES ('a','k','1',0,0)");
    migrated.exec("INSERT INTO users (id,provider,provider_subject,session_version,created_at) VALUES ('b','k','2',0,0)");
    migrated.exec("INSERT INTO friendships (requester_id,addressee_id,pair_key,status,created_at) VALUES ('a','b','a|b','pending',0)");
    migrated.exec("INSERT INTO friendships (requester_id,addressee_id,pair_key,status,created_at) VALUES ('b','a','a|b','pending',0)");
  }, /UNIQUE/, "반대 방향 관계가 두 줄 들어갔다 — 유니크 인덱스가 안 걸렸다");

  // 5. 옛 스키마(0001)에 **중복이 이미 있는 DB** 에서도 0002 가 통과하는가.
  //    운영 데이터가 깨끗하다고 가정하지 않는다 — 가정이 틀리면 실패하는 자리가 원격 DB 다.
  const dirty = fresh([readFileSync(path.join(MIG_DIR, files[0]), "utf8")]);
  dirty.exec("INSERT INTO users (id,provider,provider_subject,session_version,created_at) VALUES ('a','k','1',0,0)");
  dirty.exec("INSERT INTO users (id,provider,provider_subject,session_version,created_at) VALUES ('b','k','2',0,0)");
  dirty.exec("INSERT INTO friendships (requester_id,addressee_id,status,created_at) VALUES ('a','b','pending',1)");
  dirty.exec("INSERT INTO friendships (requester_id,addressee_id,status,created_at,accepted_at) VALUES ('b','a','accepted',2,2)");
  dirty.exec(readFileSync(path.join(MIG_DIR, files[1]), "utf8"));
  const left = dirty.prepare("SELECT requester_id, status, pair_key FROM friendships").all();
  assert.equal(left.length, 1, "중복이 정리되지 않았다");
  assert.equal(left[0].status, "accepted", "맺어진 관계 대신 대기 중인 쪽이 남았다");
  assert.equal(left[0].pair_key, "a|b", "쌍 이름이 안 채워졌다");

  // 6. **users 를 참조하는 모든 테이블이 ON DELETE CASCADE 여야 한다.**
  //    계정 삭제는 `DELETE FROM users` 한 문장이다(worker/index.js) — 한 문장이라 원자적이라는
  //    것이 그 선택의 이유인데, 그게 성립하려면 **지울 것을 CASCADE 가 빠짐없이 안다**는 전제가 있다.
  //    새 테이블을 CASCADE 없이 붙이면 탈퇴한 사람의 데이터가 조용히 남고, 아무도 안 알아챈다.
  //    사람이 기억해야 도는 규칙 대신 여기서 깨뜨린다.
  for (const { name } of migrated.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
    for (const fk of migrated.prepare(`PRAGMA foreign_key_list(${name})`).all()) {
      if (fk.table !== "users") continue;
      assert.equal(fk.on_delete, "CASCADE",
        `${name}.${fk.from} 이 users 를 참조하는데 ON DELETE ${fk.on_delete} 다 — 탈퇴해도 이 행이 남는다`);
    }
  }
  // 7. 그리고 **정말로 지워지는지** 한 번 돌려 본다. 선언과 동작은 다른 말이다
  //    (PRAGMA foreign_keys 가 꺼져 있으면 CASCADE 는 조용히 안 돈다 — 로컬 D1 은 1 로 확인했다).
  migrated.exec("INSERT INTO books (user_id,words,nickname,version,updated_at) VALUES ('a','[]','',0,0)");
  migrated.exec("INSERT INTO invite_codes (code,user_id,created_at) VALUES ('c1','a',0)");
  migrated.exec("INSERT INTO sessions (token_hash,user_id,session_version,expires_at) VALUES ('h','a',0,9e15)");
  migrated.exec("DELETE FROM users WHERE id = 'a'");
  for (const t of ["books", "invite_codes", "sessions", "friendships"]) {
    assert.equal(migrated.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0,
      `users 를 지웠는데 ${t} 에 행이 남았다 — 한 문장 삭제가 성립하지 않는다`);
  }

  // 8. **살아 있는 초대 코드는 사람당 하나**(0004). 두 탭이 동시에 친구 화면을 열면
  //    둘 다 "코드 없음"을 읽고 각자 만들었고, 먼저 응답을 받은 탭은 죽은 코드를 손에 쥐었다.
  migrated.exec("INSERT INTO users (id,provider,provider_subject,session_version,created_at) VALUES ('z','k','9',0,0)");
  migrated.exec("INSERT INTO invite_codes (code,user_id,created_at) VALUES ('live1','z',1)");
  assert.throws(() => migrated.exec("INSERT INTO invite_codes (code,user_id,created_at) VALUES ('live2','z',2)"),
    /UNIQUE/, "활성 초대 코드가 사람당 둘이 될 수 있다");
  // 폐기된 것은 여럿이어도 된다 — 아니면 회전 자체가 막힌다.
  migrated.exec("INSERT INTO invite_codes (code,user_id,created_at,revoked_at) VALUES ('dead1','z',3,3)");
  migrated.exec("INSERT INTO invite_codes (code,user_id,created_at,revoked_at) VALUES ('dead2','z',4,4)");

  // 9. **중복 활성 코드가 이미 있는 DB** 에서도 0004 가 통과하는가. 원격이 깨끗하다고
  //    가정하지 않는다 — 가정이 틀리면 실패하는 자리가 운영 DB 다(5번과 같은 이유).
  const dirtyCodes = fresh(files.slice(0, 3).map((f) => readFileSync(path.join(MIG_DIR, f), "utf8")));
  dirtyCodes.exec("INSERT INTO users (id,provider,provider_subject,session_version,created_at) VALUES ('a','k','1',0,0)");
  dirtyCodes.exec("INSERT INTO invite_codes (code,user_id,created_at) VALUES ('old','a',1)");
  dirtyCodes.exec("INSERT INTO invite_codes (code,user_id,created_at) VALUES ('new','a',2)");
  dirtyCodes.exec(readFileSync(path.join(MIG_DIR, files[3]), "utf8"));
  const alive = dirtyCodes.prepare("SELECT code FROM invite_codes WHERE revoked_at IS NULL").all();
  assert.equal(alive.length, 1, "0004 가 중복 활성 코드를 정리하지 못했다");
  assert.equal(alive[0].code, "new", "가장 최근 코드가 아니라 옛 코드를 남겼다 — 방금 공유한 링크가 죽는다");
  assert.equal(dirtyCodes.prepare("SELECT COUNT(*) n FROM invite_codes").get().n, 2, "정리하면서 행을 지웠다");

  // 10. **ledger 도 같은 대조를 받는다** (2026-08-27 · K2 중간 항목 3).
  //     `migrations-ledger/` 와 `worker/ledger-schema.sql` 이 갈라지면, 갈라진 걸 알아채는
  //     자리가 하필 **아직 만들어지지도 않은 원격 ledger D1** 이다. 실제로 이번에 두 파일을
  //     손으로 나란히 고쳤다 — 그런 편집이야말로 갈라지는 방식이다.
  const LEDGER_DIR = path.join(ROOT, "migrations-ledger");
  const lfiles = readdirSync(LEDGER_DIR).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(lfiles.length >= 2, "migrations-ledger/ 에 파일이 없다");
  const lnums = lfiles.map((f) => f.slice(0, 4));
  assert.equal(new Set(lnums).size, lnums.length, "ledger 이전 번호가 겹친다: " + lfiles.join(", "));
  for (const [i, n] of lnums.entries())
    assert.equal(Number(n), i + 1, `ledger 이전 번호가 이어지지 않는다: ${lfiles.join(", ")}`);
  const lmig = fresh(lfiles.map((f) => readFileSync(path.join(LEDGER_DIR, f), "utf8")));
  const ldec = fresh([readFileSync(path.join(ROOT, "worker/ledger-schema.sql"), "utf8")]);
  assert.deepEqual(shape(lmig), shape(ldec),
    "migrations-ledger/ 를 돌린 결과가 worker/ledger-schema.sql 과 다르다");
  // 11. **`0001` 은 재실행해도 안전하다**(주 D1 의 5번과 같은 이유 — 중간에 끊긴 적용을 이어받는다).
  lmig.exec(readFileSync(path.join(LEDGER_DIR, lfiles[0]), "utf8"));
  assert.deepEqual(shape(lmig), shape(ldec), "ledger 0001 을 두 번 돌리면 모양이 바뀐다");

  // 12. **PWA-4 묶음 2 — 새 칸 · 새 표가 설계의 약속을 실제로 지키나**(2026-12-10 · 설계서 §5-3 · §9-2).
  //     위 모양 비교는 칸과 인덱스만 본다 — CHECK · 트리거 · 외래키 동작은 여기서 따로 잰다.
  //     **이전으로 만든 DB 와 schema 로 만든 DB 둘 다** 같은 약속을 지켜야 한다(한쪽만 지키면 갈라진 것이다).
  for (const [label, db] of [["migrations", fresh(files.map((f) => readFileSync(path.join(MIG_DIR, f), "utf8")))],
                             ["schema.sql", fresh([readFileSync(path.join(ROOT, "worker/schema.sql"), "utf8")])]]) {
    const U = (id, sub) => db.exec(`INSERT INTO users (id,provider,provider_subject,session_version,created_at) VALUES ('${id}','k','${sub}',0,0)`);
    U("p", "1"); U("q", "2"); U("r", "3");
    // 12-a. 본인확인 요약 — 비어 있는(NULL) 옛 행끼리는 안 부딪히고, 같은 요약은 부딪히고, 빈 문자열끼리도 부딪힌다.
    db.exec("UPDATE users SET idv_subject_hmac = 'h1' WHERE id = 'p'");
    assert.throws(() => db.exec("UPDATE users SET idv_subject_hmac = 'h1' WHERE id = 'q'"), /UNIQUE/,
      `[${label}] 같은 본인확인 요약이 두 회원에 들어갔다 — 같은 사람 두 번 가입을 못 막는다`);
    db.exec("UPDATE users SET idv_subject_hmac = '' WHERE id = 'q'");
    assert.throws(() => db.exec("UPDATE users SET idv_subject_hmac = '' WHERE id = 'r'"), /UNIQUE/,
      `[${label}] 빈 문자열끼리 안 부딪혔다 — 설계는 「빈 문자열은 부딪힌다 · 그래서 넣지 않는다」를 전제로 한다`);
    db.exec("UPDATE users SET idv_subject_hmac = NULL WHERE id IN ('q','r')");
    // 12-b. 회원을 지우면 새 번호표 표와 다시 확인 시도 표의 행이 함께 지워진다.
    db.exec("INSERT INTO app_handoff_tickets (ticket_hash,user_id,verifier_hash,session_version,expires_at) VALUES ('t1','p','v',0,9)");
    db.exec("INSERT INTO idv_reverify_attempts (user_id,session_version,purpose,attempt_hash,issued_at,expires_at,state) VALUES ('p',0,'x','a1',0,9,'s')");
    assert.throws(() => db.exec("INSERT INTO idv_reverify_attempts (user_id,session_version,purpose,attempt_hash,issued_at,expires_at,state) VALUES ('q',0,'x','a1',0,9,'s')"),
      /UNIQUE/, `[${label}] 시도 번호 요약이 겹쳤다`);
    db.exec("DELETE FROM users WHERE id = 'p'");
    for (const t of ["app_handoff_tickets", "idv_reverify_attempts"])
      assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0,
        `[${label}] 회원을 지웠는데 ${t} 에 행이 남았다 — 지워진 사람의 번호표 · 시도가 산다`);
    // 12-c. 공사 세대 표 — 처음부터 한 줄이 있고, 늘리기는 되고, 줄이기 · 지우기 · 둘째 줄 · 덮어 넣기로 되돌리기는 안 된다.
    const fence = () => db.prepare("SELECT COUNT(*) n, MAX(generation) g FROM migration_fence").get();
    assert.equal(fence().n, 1, `[${label}] 공사 세대 표에 첫 줄이 없다 — 맞추는 문장이 0행이 된다`);
    db.exec("UPDATE migration_fence SET generation = generation + 3 WHERE id = 1");
    const g0 = fence().g;
    assert.throws(() => db.exec("UPDATE migration_fence SET generation = generation - 1 WHERE id = 1"), /only increases/,
      `[${label}] 공사 세대가 줄었다`);
    assert.throws(() => db.exec("DELETE FROM migration_fence"), /only increases/, `[${label}] 공사 세대 줄이 지워졌다`);
    db.exec("INSERT INTO migration_fence (id, generation) VALUES (2, 0)");   // 줄이 있으면 넣기는 조용히 버려진다
    assert.deepEqual(fence(), { n: 1, g: g0 }, `[${label}] 공사 세대 표에 둘째 줄이 들어갔다`);
    db.exec("INSERT OR REPLACE INTO migration_fence (id, generation) VALUES (1, 0)");
    assert.deepEqual(fence(), { n: 1, g: g0 }, `[${label}] 덮어 넣기로 공사 세대가 되돌아갔다`);
  }
  // 12-d. 삭제 표식 장부 — 장벽 칸 셋은 모두 비거나 모두 차고, 세대는 늘기만 하고 장벽을 풀어도 남는다.
  for (const [label, db] of [["migrations-ledger", fresh(lfiles.map((f) => readFileSync(path.join(LEDGER_DIR, f), "utf8")))],
                             ["ledger-schema.sql", fresh([readFileSync(path.join(ROOT, "worker/ledger-schema.sql"), "utf8")])]]) {
    const m = () => db.prepare("SELECT barrier_kind k, barrier_owner o, barrier_expires_at e, barrier_generation g FROM maintenance WHERE id = 1").get();
    assert.deepEqual(m(), { k: null, o: null, e: null, g: 0 }, `[${label}] 장벽 칸의 처음 값이 비어 있지 않다`);
    for (const half of ["barrier_kind = 'b'", "barrier_kind = 'b', barrier_owner = 'w'", "barrier_expires_at = 9"])
      assert.throws(() => db.exec(`UPDATE maintenance SET ${half} WHERE id = 1`), /CHECK/,
        `[${label}] 장벽 칸이 반쪽으로 찼다(${half})`);
    db.exec("UPDATE maintenance SET barrier_kind = 'b', barrier_owner = 'w', barrier_expires_at = 9, barrier_generation = barrier_generation + 1 WHERE id = 1");
    db.exec("UPDATE maintenance SET barrier_kind = NULL, barrier_owner = NULL, barrier_expires_at = NULL WHERE id = 1");
    assert.equal(m().g, 1, `[${label}] 장벽을 풀었더니 세대 값이 사라졌다`);
    assert.throws(() => db.exec("UPDATE maintenance SET barrier_generation = 0 WHERE id = 1"), /only increases/,
      `[${label}] 장벽 세대가 줄었다`);
    assert.throws(() => db.exec("DELETE FROM maintenance"), /only increases/,
      `[${label}] 유지보수 줄이 지워졌다 — 다시 넣으면 장벽 세대가 0 으로 돌아간다`);
    db.exec("INSERT OR REPLACE INTO maintenance (id, mode, epoch) VALUES (1, 'open', 1)");
    assert.equal(m().g, 1, `[${label}] 덮어 넣기로 장벽 세대가 되돌아갔다`);
    // 12-e. 열람 대장 — 회원 표 밖이라 외래키가 없고, 칸이 비면 거절한다.
    assert.deepEqual(db.prepare("PRAGMA foreign_key_list(admin_reads)").all(), [],
      `[${label}] 열람 대장이 무엇인가를 참조한다 — 회원과 함께 지워지면 「누가 봤나」를 물을 수 없다`);
    assert.throws(() => db.exec("INSERT INTO admin_reads (id,admin_name,subject_ref,access_from,action,key_check,reason) VALUES ('1','a','s','f','x','k','r')"),
      /NOT NULL/, `[${label}] 열람 대장에 시각 없는 행이 들어갔다`);
  }

  console.log(`test-migrations: 통과 — 주 ${files.length}개 · ledger ${lfiles.length}개 이전, `
    + `각자 schema 와 같은 모양, 중복 정리, users CASCADE 전수, 활성 초대 코드 1개, 묶음 2 새 칸 약속(요약 겹침 · 새 표 연쇄 삭제 · 세대 늘기만 · 장벽 셋 함께)`);
}
