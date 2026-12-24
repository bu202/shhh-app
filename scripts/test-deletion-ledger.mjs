// 삭제 표식 · 유지보수 · 복원 방어. `node scripts/test-deletion-ledger.mjs`
//
// 재는 것: **지운 사람이 복원으로 되살아났을 때 다시 지울 근거가 남는가**, 그리고
// 그 근거를 만드는 절차가 **중간에 죽어도 안전한가**.
//
// ⚠️ 진짜 `time-travel restore` 를 부르지 않는다. 두 sqlite 인스턴스를 만들어
//    「지금 것」과 「복원된 과거 것」을 흉내내고, 병합은 **순수 함수**로 부른다.
//
// 설계서 §13-5 의 T1~T3 · T5 · T7 · T9~T17 · T36~T39 을 구현한다
// (T4 · T6 · T8 · T40~T43 은 HTTP 계층이라 test-friends.mjs 에 있다).
// ⚠️ **가장 먼저 온다.** 운영 코드는 `crypto.subtle.timingSafeEqual()` 을 부르는데
//    Node 에는 그 메서드가 없다 — 어댑터는 `scripts/` 에만 살고 배포되지 않는다.
import "./_workers-shim.mjs";
import "./_build-contract.mjs";   // 요청에 빌드 계약을 붙인다(위협 80 · 테스트 전용)
import assert from "node:assert";
import worker, { createAccountWithPolicy, newSession } from "../worker/index.js";
import {
  deletionMark, DELETION_KEY_VERSION, acquireLease, leaseAlive, releaseLease, activeLeases,
  markPending, markConfirmed, sweepConfirmed, pendingAlertCount, pendingTotalCount,
  CONFIRMED_RETENTION, PENDING_ALERT, restoreWindow, coveringBackups, TIME_TRAVEL_DAYS,
  drainState, rememberDeletionKey, LEASE_MODES_REQUEST, LEASE_MODES_CLEANUP,
} from "../worker/ledger.js";
import {
  setMode, markDrained, reconcile, removeStalePending, mergeDeletions, restoreTargets,
  scanUserMarks, restoreGate, beginRestore, RESTORE_CONDITIONS, RESTORE_STATE, reopenReport,
  drainReport, restorePreflight, resolveStaleLeases, acquireBarrier, releaseBarrier, takeoverBarrier, barrierAlert, SHUTTER_ALERT_MS,
} from "../worker/ops.js";
import { makeD1, makeLedger, asRequest } from "./_d1.mjs";

const ORIGIN = "https://app.test";
let n = 0;
const t = (m) => { n++; return m; };
const KEY32 = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => i + 3)).toString("base64url");

function makeEnv(extra = {}) {
  return { APP_ORIGIN: ORIGIN, STATE_KEY: "k", RL_KEY: "r",
           DEV_RATE_LIMIT: "1",   // 로컬 전용 남용 방어 스위치(위협 50). 없으면 계정 라우트가 503
           SIGNUP_STATE_KEY: KEY32, TOMBSTONE_KEY: "tk", DELETION_KEY: "dk",
           SESSION_ENVELOPE_KEY: "env-key",
           DB: makeD1(), LEDGER: makeLedger(), ...extra };
}
const lrows = (env, sql, ...a) => env.LEDGER._db.prepare(sql).all(...a);
const lcount = (env, where = "") => env.LEDGER._db.prepare(`SELECT COUNT(*) n FROM deletions ${where}`).get().n;
const ucount = (env) => env.DB._db.prepare("SELECT COUNT(*) n FROM users").get().n;
let seq = 0;
const mkUser = async (env, sub = "u" + ++seq) => {
  const uid = await asRequest(env, (fe) => createAccountWithPolicy(fe, "kakao", sub,
    { stateHash: "s-" + sub + Math.random(), stateExp: Date.now() + 600e3, occurredAt: Date.now() }));
  return { uid, token: await asRequest(env, (fe) => newSession(fe, uid)) };
};
const call = (env, token, path, method = "GET") => worker.fetch(new Request("https://api.test" + path, {
  method, headers: { Origin: ORIGIN, "Content-Type": "application/json",
                     ...(token ? { Cookie: "shh_s=" + token } : {}) },
}), env);

// ══ A. 정상 삭제와 표식 ══════════════════════════════════════════════════
{
  const env = makeEnv();
  const A = await mkUser(env, "alpha");
  const mark = await deletionMark(env, A.uid);

  // A1. 표식은 **되돌릴 수 없고 uid 를 담지 않는다.**
  assert.ok(!mark.includes(A.uid), t("A1: 표식이 uid 를 담고 있다"));
  assert.notEqual(mark, await deletionMark({ ...env, DELETION_KEY: "other" }, A.uid),
    t("A1: 키를 바꿔도 표식이 같다 — 전용 키를 안 쓴다"));
  await assert.rejects(() => deletionMark({ ...env, DELETION_KEY: undefined }, A.uid),
    t("A1: 키 없이 표식을 만들었다 — 평문 해시로 되돌아가면 안 된다"));

  // A2. 정상 삭제 → 계정 없음 + **confirmed 표식**.
  assert.equal((await call(env, A.token, "/me", "DELETE")).status, 200, t("A2: 정상 삭제가 실패했다"));
  assert.equal(ucount(env), 0, t("A2: 계정이 안 지워졌다"));
  const row = lrows(env, "SELECT * FROM deletions")[0];
  assert.ok(row, t("A2: 표식이 안 남았다 — 복원하면 되살아나고 아무도 모른다"));
  assert.equal(row.mark, mark, t("A2: 표식 값이 다르다"));
  assert.ok(row.confirmed_at != null, t("A2: 확정 기록이 없다"));
  assert.equal(row.key_version, DELETION_KEY_VERSION, t("A2: key_version 이 없다"));
  // **expires_at 이 확정 시점 기준으로 다시 계산됐는가.** pending 때의 값은 임시값이다.
  assert.equal(row.expires_at, row.confirmed_at + CONFIRMED_RETENTION, t("A2: expires_at 을 다시 계산하지 않았다"));
  assert.equal(row.pending_alert_at, row.pending_at + PENDING_ALERT, t("A2: 경보 시각이 안 맞다"));
  // 표에 **개인정보가 없다.**
  assert.equal(Object.keys(row).sort().join(","),
    "confirmed_at,expires_at,key_version,mark,pending_alert_at,pending_at",
    t("A2: 표식 표에 컬럼이 늘었다 — 이 표에는 표식 하나만 있어야 한다"));
  // lease 는 해제됐다.
  assert.equal(await activeLeases(env), 0, t("A2: 삭제가 끝났는데 lease 가 살아 있다"));

  // A3. **ledger 나 키가 없으면 지우지 않는다.** 표식 없는 삭제가 이 설계가 막으려는 그것이다.
  const B = await mkUser(env, "beta");
  for (const miss of [{ LEDGER: undefined }, { DELETION_KEY: undefined }]) {
    const r = await call({ ...env, ...miss }, B.token, "/me", "DELETE");
    assert.equal(r.status, 503, t(`A3: ${Object.keys(miss)[0]} 없이 삭제가 진행됐다`));
  }
  assert.equal(ucount(env), 1, t("A3: 거부했는데 계정이 지워졌다"));
  // 세션이 살아 있어야 **그 자리에서 재시도**할 수 있다.
  assert.equal((await call(env, B.token, "/me")).status, 200, t("A3: 실패했는데 세션까지 죽었다"));
}

// ══ B. 실패 매트릭스 ═════════════════════════════════════════════════════
{
  // B1. pending 기록이 실패하면 **주 D1 을 건드리지 않는다.**
  const env = makeEnv();
  const A = await mkUser(env, "pfail");
  const realPrep = env.LEDGER.prepare.bind(env.LEDGER);
  env.LEDGER = { ...env.LEDGER, _db: env.LEDGER._db,
    prepare: (sql) => sql.includes("INSERT INTO deletions")
      ? { bind: () => ({ run: async () => { throw new Error("ledger down"); } }) } : realPrep(sql) };
  const r = await call(env, A.token, "/me", "DELETE");
  assert.equal(r.status, 500, t("B1: pending 이 실패했는데 성공이라 답했다"));
  assert.equal(ucount(env), 1, t("B1: pending 이 실패했는데 계정을 지웠다 — 표식 없는 삭제다"));
}
{
  // B2. 주 D1 삭제가 실패하면 **pending 은 남고 사용자는 재시도할 수 있다.**
  //     남는 쪽이 안전하다 — pending 은 어떤 경우에도 재삭제에 쓰이지 않기 때문이다.
  const env = makeEnv();
  const A = await mkUser(env, "dfail");
  const realDb = env.DB.prepare.bind(env.DB);
  env.DB = { ...env.DB, _db: env.DB._db, batch: env.DB.batch.bind(env.DB),
    prepare: (sql) => sql.startsWith("DELETE FROM users")
      ? { bind: () => ({ run: async () => { throw new Error("D1 down"); } }) } : realDb(sql) };
  assert.equal((await call(env, A.token, "/me", "DELETE")).status, 500, t("B2: 삭제 실패를 성공이라 답했다"));
  assert.equal(ucount(env), 1, t("B2: 실패했는데 계정이 없다"));
  assert.equal(lcount(env), 1, t("B2: pending 표식이 안 남았다"));
  assert.equal(lrows(env, "SELECT * FROM deletions")[0].confirmed_at, null, t("B2: 확정으로 기록됐다"));
  assert.equal(await activeLeases(env), 0, t("B2: 실패했는데 lease 가 안 풀렸다"));
  // 세션이 살아 있어 그 화면에서 다시 누를 수 있다.
  assert.equal((await call(env, A.token, "/me")).status, 200, t("B2: 실패했는데 세션까지 죽었다"));
}
{
  // B3. **확정 기록만 실패하면 사용자에게는 성공이다.** 계정은 실제로 없다 —
  //     붙잡아 둘 이유가 없고, 나머지는 reconciliation 이 승격한다.
  const env = makeEnv();
  const A = await mkUser(env, "cfail");
  const realPrep = env.LEDGER.prepare.bind(env.LEDGER);
  env.LEDGER = { ...env.LEDGER, _db: env.LEDGER._db,
    prepare: (sql) => sql.includes("UPDATE deletions")
      ? { bind: () => ({ run: async () => { throw new Error("confirm down"); } }) } : realPrep(sql) };
  assert.equal((await call(env, A.token, "/me", "DELETE")).status, 200, t("B3: 계정이 지워졌는데 실패라 답했다"));
  assert.equal(ucount(env), 0, t("B3: 계정이 안 지워졌다"));
  assert.equal(lrows(env, "SELECT * FROM deletions")[0].confirmed_at, null, t("B3: 확정이 기록됐다"));
}

// ══ C. 유지보수 · lease · epoch (T1 · T2 · T3 · T5) ══════════════════════
{
  const env = makeEnv();
  const A = await mkUser(env, "t1");
  const mark = await deletionMark(env, A.uid);

  // ── T1. saga 를 **주 D1 삭제 직전에 멈춘** 상태를 만든다.
  const lease = await acquireLease(env);
  assert.ok(lease, t("T1: 열려 있는데 lease 를 못 땄다"));
  assert.ok(await markPending(env, lease, mark), t("T1: pending 을 못 남겼다"));
  // 유지보수로 전환하고 epoch 를 올린다.
  const g = await setMode(env, "maintenance");
  assert.equal(g.mode, "maintenance", t("T1: 전환이 안 됐다"));
  // ★ **유지보수 전환은 in-flight 요청을 끝내지 못한다.** drain 카운트가 0이면 실패다.
  assert.equal(await activeLeases(env), 1,
    t("T1: 전환 직후 활성 lease 가 0이다 — 「막기 시작했다」를 「빠져나갔다」로 읽고 있다"));
  assert.equal(lcount(env), 1, t("T1: pending 표식이 사라졌다"));
  assert.equal(ucount(env), 1, t("T1: 계정이 이미 지워졌다"));
  assert.equal((await markDrained(env)).drained, false, t("T1: lease 가 살아 있는데 drain 됐다고 한다"));

  // ── T2. 그 상태에서 reconciliation 은 **거부된다.** 증거 없이는 실행하지 않는다.
  const rec = await reconcile(env);
  assert.equal(rec.ok, false, t("T2: 활성 lease 가 있는데 reconciliation 이 실행됐다"));
  assert.match(rec.why, /lease/, t("T2: 거부 사유가 lease 가 아니다"));
  assert.equal(lcount(env), 1, t("T2: 거부했는데 ledger 가 바뀌었다"));
  assert.equal(ucount(env), 1, t("T2: 거부했는데 계정이 바뀌었다"));

  // ── T5. ★ **옛 epoch 의 lease 로는 못 쓴다.** epoch 가 올랐으므로 fencing 이 막는다.
  assert.equal(await leaseAlive(env, lease), false,
    t("T5: 옛 epoch 의 lease 가 아직 살아 있다고 판정된다"));
  const before = JSON.stringify(lrows(env, "SELECT * FROM deletions"));
  assert.equal(await markConfirmed(env, lease, mark), false, t("T5: 옛 epoch 의 lease 로 확정이 기록됐다"));
  assert.equal(JSON.stringify(lrows(env, "SELECT * FROM deletions")), before, t("T5: ledger 가 바뀌었다"));
  // ── T5b. ★ **`maintenance` 에서는 새 임차증을 딸 수 있다. `restore_closed` 에서만 막힌다.**
  //   결정 A′(2026-08-18)로 바뀐 자리다. `maintenance` 는 **읽기를 허용하는 상태**라
  //   거기서 획득을 막으면 허용된 읽기가 추적 밖에서 돌고, 그러면 재려던 것을 못 잰다.
  //   대신 새 임차증은 **새 epoch** 를 달고 나오므로 옛 epoch 의 쓰기는 위 T5 대로 계속 막힌다.
  const midLease = await acquireLease(env);
  assert.ok(midLease, t("T5b: maintenance 인데 읽기용 임차증을 못 땄다 — 허용된 읽기가 추적 밖이 된다"));
  assert.equal(await leaseAlive(env, midLease), true, t("T5b: 새 임차증이 곧바로 죽어 있다"));
  await releaseLease(env, midLease);
  // restore_closed 에서는 **원자적으로 거부**된다 — 그래야 활성 수가 0 으로 내려간다.
  await setMode(env, "restore_closed");
  assert.equal(await acquireLease(env), null, t("T5b: restore_closed 인데 새 임차증을 땄다"));
  // ⚠️ **여기서 `setMode(env, "maintenance")` 를 부를 수 없다**(2026-08-19). `restore_closed` 에서
  //    읽기가 열리는 모드로 가는 길에는 전부 재개방 검증이 걸리고, 지금은 임차증도 pending 도
  //    남아 있어 정당하게 거부된다(재현 R1 · test-reaudit R1-b 가 그 전수 표를 잰다).
  //    이 블록이 재는 것은 임차증 획득이라, 게이트만 직접 되돌린다.
  await assert.rejects(() => setMode(env, "maintenance"), /읽기를 다시 열 수 없다/,
    t("T5b: restore_closed 에서 검증 없이 maintenance 로 옮겨졌다"));
  env.LEDGER._db.prepare("UPDATE maintenance SET mode = 'maintenance' WHERE id = 1").run();

  // ── T3. saga 를 정상 종료시킨다 → lease 해제 → reconciliation 허용.
  //   ⚠️ **T2 와 쌍으로 봐야** 「거부가 늘 거부」가 아님이 증명된다.
  await releaseLease(env, lease);
  assert.equal(await activeLeases(env), 0, t("T3: 해제했는데 lease 가 남았다"));
  const d = await markDrained(env);
  assert.equal(d.drained, true, t("T3: lease 0건인데 drain 이 아니라고 한다"));
  // 계정을 실제로 지운 뒤 승격이 일어나는지 본다(계정이 살아 있으면 승격하면 안 된다 — T37).
  env.DB._db.exec(`DELETE FROM users WHERE id = '${A.uid}'`);
  const rec2 = await reconcile(env);
  assert.equal(rec2.ok, true, t("T3: lease 0건인데 reconciliation 이 거부됐다"));
  assert.equal(rec2.promoted, 1, t("T3: 승격이 안 일어났다"));
  const row = lrows(env, "SELECT * FROM deletions")[0];
  assert.ok(row.confirmed_at != null, t("T3: 승격했는데 confirmed_at 이 없다"));
  assert.equal(row.expires_at, row.confirmed_at + CONFIRMED_RETENTION, t("T3: 승격 시 expires_at 재계산 안 했다"));
}

// ══ D. promote-only 와 살아 있는 계정 (T36 ~ T39) ════════════════════════
{
  // T36. pending + **계정 없음** → 승격. expires_at 은 산식으로 다시 계산한다(숫자 하드코딩 금지).
  const env = makeEnv();
  const A = await mkUser(env, "gone");
  const mark = await deletionMark(env, A.uid);
  const lease = await acquireLease(env);
  await markPending(env, lease, mark);
  await releaseLease(env, lease);
  env.DB._db.exec(`DELETE FROM users WHERE id = '${A.uid}'`);
  await setMode(env, "maintenance");
  // ⚠️ **reconcile 은 이 epoch 의 drain 증거를 요구한다**(2026-08-25 · T82-f). 두 DB 를
  //    페이지 단위로 훑는 판정이라 한 문장으로 못 만들고, 훑는 동안 아무도 안 돈다는
  //    근거가 이것뿐이다.
  assert.equal((await markDrained(env)).drained, true, t("T36: 조용한데 drain 인증이 거부됐다"));
  const r = await reconcile(env);
  assert.equal(r.promoted, 1, t("T36: 계정이 없는 pending 이 승격되지 않았다"));
  const row = lrows(env, "SELECT * FROM deletions")[0];
  assert.equal(row.expires_at, row.confirmed_at + CONFIRMED_RETENTION, t("T36: expires_at 산식이 다르다"));
}
{
  // T37. ★ pending + **계정이 살아 있음** → **아무것도 하지 않는다.**
  //   살아 있는 계정의 pending 은 「실패 기록」이지 대기 중인 삭제 명령이 아니다.
  //   지우면 사용자가 「못 지웠어요」를 보고 계속 쓰던 계정이 예고 없이 사라진다.
  const env = makeEnv();
  const A = await mkUser(env, "alive");
  await call(env, A.token, "/book", "PUT");            // 실패 뒤에도 계속 쓴다
  const lease = await acquireLease(env);
  await markPending(env, lease, await deletionMark(env, A.uid));
  await releaseLease(env, lease);
  await setMode(env, "maintenance");
  const before = { l: JSON.stringify(lrows(env, "SELECT * FROM deletions")), u: ucount(env),
                   b: env.DB._db.prepare("SELECT COUNT(*) n FROM books").get().n,
                   f: env.DB._db.prepare("SELECT COUNT(*) n FROM friendships").get().n };
  assert.equal((await markDrained(env)).drained, true, t("T37: 조용한데 drain 인증이 거부됐다"));
  const r = await reconcile(env);
  assert.equal(r.ok, true, t("T37: reconciliation 이 실행되지 않았다"));
  assert.equal(r.promoted, 0, t("T37: 살아 있는 계정의 pending 이 승격됐다"));
  assert.equal(r.kept, 1, t("T37: pending 이 그대로 남지 않았다"));
  assert.deepEqual({ l: JSON.stringify(lrows(env, "SELECT * FROM deletions")), u: ucount(env),
                     b: env.DB._db.prepare("SELECT COUNT(*) n FROM books").get().n,
                     f: env.DB._db.prepare("SELECT COUNT(*) n FROM friendships").get().n },
    before, t("T37: 살아 있는 계정의 pending 을 보고 무언가를 바꿨다"));

  // T38. ★ **옛 pending 으로 삭제 saga 를 다시 시작하는 경로가 없다.**
  //   운영 코드 어디에도 pending 을 근거로 `DELETE FROM users` 를 부르는 자리가 없어야 한다.
  const fs = await import("node:fs");
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  for (const f of ["worker/ops.js", "worker/cleanup/index.js", "worker/ledger.js"]) {
    const src = strip(fs.readFileSync(new URL("../" + f, import.meta.url), "utf8"));
    assert.ok(!/DELETE\s+FROM\s+users/i.test(src),
      t(`T38: ${f} 에 users 를 지우는 문장이 있다 — 새 삭제는 사용자의 새 요청으로만 시작한다`));
  }
  // 주 worker 에는 딱 하나 있고, 그건 **사용자의 DELETE /me** 안이다.
  const w = strip(fs.readFileSync(new URL("../worker/index.js", import.meta.url), "utf8"));
  assert.equal((w.match(/DELETE FROM users/g) || []).length, 1,
    t("T38: worker/index.js 에 users 삭제 문장이 하나가 아니다"));

  // T39. **조건이 빠진 수동 제거는 거부된다.**
  //   ⚠️ 「재확인 수단(mark 함수)이 없음」은 2026-08-19 부터 **경우의 수가 아니다** — 그 함수는
  //      이제 코드가 소유한다(호출자가 넘긴 함수가 삭제 증거를 정하던 것이 재현 R4 다).
  //      대신 「지금 키가 표식을 만든 키와 다름」이 새 거부 사유이고 test-reaudit R4-b 가 잰다.
  const marks = lrows(env, "SELECT mark FROM deletions").map((x) => x.mark);
  for (const [why, opts, envv] of [
    ["운영 판정 없음", { confirmedByOperator: false }, env],
    ["키가 다름", { confirmedByOperator: true }, { ...env, DELETION_KEY: "다른키" }],
  ]) {
    const rr = await removeStalePending(envv, marks, opts);
    assert.equal(rr.ok, false, t(`T39: ${why} 인데 제거가 실행됐다`));
  }
  assert.equal(lcount(env), 1, t("T39: 거부했는데 표식이 지워졌다"));
  // 조건을 다 채워도 **계정이 살아 있으면** 지운다 — 그것이 stale pending 의 정의다.
  const okRm = await removeStalePending(env, marks, { confirmedByOperator: true });
  assert.equal(okRm.removed, 1, t("T39: 조건을 다 채웠는데 제거되지 않았다"));
  // 반대로 **계정이 없으면 거부한다** — 그건 승격 대상이지 제거 대상이 아니다.
  const env2 = makeEnv();
  const C = await mkUser(env2, "vanished");
  const m2 = await deletionMark(env2, C.uid);
  const l2 = await acquireLease(env2);
  await markPending(env2, l2, m2);
  await releaseLease(env2, l2);
  env2.DB._db.exec(`DELETE FROM users WHERE id = '${C.uid}'`);
  await setMode(env2, "maintenance");
  const rr2 = await removeStalePending(env2, [m2], { confirmedByOperator: true });
  assert.equal(rr2.removed, 0, t("T39: 계정이 없는 pending 을 지웠다 — 표식 없는 삭제가 된다"));
  assert.equal(lcount(env2), 1, t("T39: 거부했는데 표식이 사라졌다"));
}

// ══ E. ledger 병합 (T9 ~ T14) ════════════════════════════════════════════
// 두 목록을 **순수 함수**로 병합한다. 진짜 restore 는 부르지 않는다.
{
  const base = (o = {}) => ({ mark: "m1", key_version: 1, pending_at: 100,
                              pending_alert_at: 200, confirmed_at: null, expires_at: 1000, ...o });
  const ok = (rows) => ({ ok: true, rows });

  // T9. confirmed_at 이 양쪽 다 있으면 **더 늦은 값**. 이른 값을 고르면 보호가 준다.
  let r = mergeDeletions(ok([base({ confirmed_at: 500, expires_at: 500 })]),
                         ok([base({ confirmed_at: 300, expires_at: 300 })]));
  assert.equal(r.rows[0].confirmed_at, 500, t("T9: confirmed_at 이 더 이른 값으로 병합됐다"));

  // T10. expires_at 은 **더 큰 값**. 보존을 짧게 하는 방향은 언제나 위험한 쪽이다.
  r = mergeDeletions(ok([base({ expires_at: 900 })]), ok([base({ expires_at: 1500 })]));
  assert.equal(r.rows[0].expires_at, 1500, t("T10: expires_at 이 더 작은 값으로 병합됐다"));

  // T11. pending_at 은 **더 이른 값**. 최초 시도 시각이 사실이고, 늦으면 경보가 밀린다.
  r = mergeDeletions(ok([base({ pending_at: 400, pending_alert_at: 500 })]),
                     ok([base({ pending_at: 100, pending_alert_at: 200 })]));
  assert.equal(r.rows[0].pending_at, 100, t("T11: pending_at 이 더 늦은 값으로 병합됐다"));
  assert.equal(r.rows[0].pending_alert_at, 200, t("T11: 경보 시각이 밀렸다"));

  // T12. ★ **key_version 이 다르면 병합하지 않고 중단한다.** 자동 판단 금지.
  r = mergeDeletions(ok([base({ key_version: 2 })]), ok([base({ key_version: 1 })]));
  assert.equal(r.ok, false, t("T12: key_version 이 다른데 병합했다"));
  assert.match(r.why, /key_version/, t("T12: 중단 사유가 key_version 이 아니다"));
  assert.equal(r.rows, undefined, t("T12: 중단했는데 결과를 돌려줬다"));

  // T13. 내보내기가 검증되지 않으면 병합하지 않는다. **검증 불가 = 복원 금지.**
  for (const bad of [{ ok: false, rows: [] }, { ok: true }, null, { rows: [base()] }]) {
    assert.equal(mergeDeletions(ok([base()]), bad).ok, false, t("T13: 검증 안 된 입력으로 병합했다"));
    assert.equal(mergeDeletions(bad, ok([base()])).ok, false, t("T13: 검증 안 된 입력으로 병합했다"));
  }

  // T14. ★ **「어떻게든 진행」 경로가 없다.** 강제 진행 플래그·기본값 병합이 소스에 없어야 한다.
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../worker/ops.js", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  for (const bad of [/force/i, /fallback/i, /ignoreConflict/i, /assumeSame/i]) {
    assert.ok(!bad.test(src), t(`T14: ops.js 에 강제 진행 경로 ${bad} 가 있다`));
  }
  // 인자를 더 준다고 통과하지도 않는다(있지도 않은 옵션이 조용히 먹지 않는지).
  assert.equal(mergeDeletions(ok([base({ key_version: 2 })]), ok([base({ key_version: 1 })]),
    { force: true }).ok, false, t("T14: 세 번째 인자로 강제 병합이 통했다"));

  // 병합이 실제로 쓸모 있는지도 본다(막는 쪽만 재면 「전부 막는 병합」도 통과한다).
  r = mergeDeletions(ok([base({ mark: "a" })]), ok([base({ mark: "b" })]));
  assert.equal(r.ok, true, t("T9~14: 정상 병합이 막혔다"));
  assert.deepEqual(r.rows.map((x) => x.mark), ["a", "b"], t("T9~14: 한쪽 목록이 사라졌다"));
}

// ══ F. 재삭제 대상 산출 (T15 ~ T17) ══════════════════════════════════════
{
  // 키를 돌린 뒤에는 같은 사람에게 v1·v2 표식이 둘 다 있을 수 있다.
  // ★ **표식 개수로 세면 정상 상황이 실패로 판정된다.** 세는 단위는 고유 UID 다.
  const userMarks = [
    { uid: "U1", marks: ["m-v1-U1", "m-v2-U1"] },   // T15: v1 pending + v2 confirmed
    { uid: "U2", marks: ["m-v1-U2"] },              // T16: confirmed + pending 같은 UID
    { uid: "U3", marks: ["m-v1-U3"] },              // T17: pending 만 있다
    { uid: "U4", marks: ["m-v1-U4"] },              // 표식 없음
  ];
  const ledger = [
    { mark: "m-v1-U1", key_version: 1, confirmed_at: null },       // pending
    { mark: "m-v2-U1", key_version: 2, confirmed_at: 111 },        // confirmed
    { mark: "m-v1-U2", key_version: 1, confirmed_at: 222 },        // confirmed
    { mark: "m-extra-U2", key_version: 1, confirmed_at: null },    // 같은 사람의 pending
    { mark: "m-v1-U3", key_version: 1, confirmed_at: null },       // pending 만
  ];
  const targets = restoreTargets(userMarks, ledger);
  // T15. 표식 수는 2인데 대상은 **1명**이다.
  assert.ok(targets.includes("U1"), t("T15: 키 회전으로 표식이 둘인 사람이 대상에서 빠졌다"));
  assert.equal(targets.filter((x) => x === "U1").length, 1, t("T15: 같은 사람이 두 번 세어졌다"));
  // T16. confirmed 가 pending 을 이긴다.
  assert.ok(targets.includes("U2"), t("T16: pending 이 confirmed 를 무효화했다"));
  // T17. ★ pending-only 는 **대상이 아니다.** 그것으로 지우면 살아 있는 계정을 지운다.
  assert.ok(!targets.includes("U3"), t("T17: pending 만 있는 사람이 재삭제 대상이 됐다"));
  assert.ok(!targets.includes("U4"), t("T17: 표식이 없는 사람이 대상이 됐다"));
  assert.equal(targets.length, 2, t("T17: 대상 수가 2가 아니다"));
  // 검증식: **지운 users 행 수 == 고유 UID 수**.
  assert.equal(new Set(targets).size, targets.length, t("T17: 대상 목록에 중복이 있다"));

  // 실제 DB 를 훑는 쪽도 같은 답을 내는가.
  const env = makeEnv();
  const A = await mkUser(env, "scan-a"), B = await mkUser(env, "scan-b");
  const marks = await scanUserMarks(env, [(uid) => deletionMark(env, uid)]);
  assert.equal(marks.length, 2, t("F: 스캔이 계정을 다 못 읽었다"));
  const hit = restoreTargets(marks, [{ mark: await deletionMark(env, A.uid), confirmed_at: 1 }]);
  assert.deepEqual(hit, [A.uid], t("F: 스캔 결과로 대상을 못 골랐다"));
  assert.ok(!hit.includes(B.uid), t("F: 표식이 없는 계정이 대상이 됐다"));
}

// ══ F2. 임차증 수명 — 해제는 지우고, 미해제는 남긴다 ══════════════════════
// A′ 로 요청마다 행이 하나씩 생긴다. 표시만 남기면 정리 크론(시간당 200행)보다 빨리 쌓여
// **표가 영원히 자란다.** 그래서 해제는 DELETE 다. 대신 **미해제 행은 절대 안 지운다.**
{
  const env = makeEnv();
  const rows = () => env.LEDGER._db.prepare("SELECT COUNT(*) n FROM write_leases").get().n;
  const l1 = await acquireLease(env);
  assert.equal(rows(), 1, t("F2: 임차증을 땄는데 행이 없다"));
  await releaseLease(env, l1);
  assert.equal(rows(), 0, t("F2: 해제했는데 행이 남았다 — 요청마다 쌓이면 표가 무한히 자란다"));
  assert.equal(await leaseAlive(env, l1), false, t("F2: 지운 임차증이 살아 있다고 판정된다"));

  // 미해제(죽은 요청) 행은 만료돼도 남고, 정리 크론도 안 지운다.
  const now = Date.now();
  env.LEDGER._db.prepare(
    "INSERT INTO write_leases (lease_id, epoch, started_at, expires_at) VALUES (?,?,?,?)")
    .run("dead", 1, now - 7200e3, now - 3600e3);
  const { runCleanup } = await import("../worker/cleanup/index.js");
  await runCleanup({ DB: env.DB, LEDGER: env.LEDGER }, now);
  assert.equal(rows(), 1, t("F2: 정리 크론이 미해제 임차증을 지웠다 — stale 증거가 사라진다"));
  assert.equal((await drainState(env, now)).stale, 1, t("F2: 정리 뒤에도 stale 로 세어져야 한다"));
}

// ══ G. 복원 금지 gate (T7) ═══════════════════════════════════════════════
{
  // T7. ★ 전역 drain 이 없는 상태에서 **복원 절차 진입이 거부된다.**
  //   금지 gate 가 문서가 아니라 **실행되는 검사**로 존재해야 한다 —
  //   사람이 기억해야 도는 규칙은 언젠가 잊힌다.
  const g = restoreGate();
  assert.equal(g.allowed, false, t("T7: 아직 미충족이 남았는데 복원이 허용된다"));
  assert.equal(g.restoreAllowed, false, t("T7: 앱 코드가 복원을 허용한다고 말한다"));
  assert.match(g.why, /사전점검|막지 못한다/, t("T7: 이 검사가 무엇인지(사전점검) 말하지 않는다"));
  assert.throws(() => beginRestore(), /RESTORE_FORBIDDEN|금지/, t("T7: 복원 절차가 시작됐다"));

  // ── T7-b. ★ **임의의 상태 객체로는 통과할 수 없다.**
  //   2026-08-19 까지 여기에는 정반대의 단언이 있었다: 아홉을 전부 true 로 적은 객체를 넘겨
  //   `allowed === true` 가 되는 것을 「gate 가 열린다」고 확인하고 있었다. 그건 gate 가
  //   **인자로 우회된다**는 뜻이고, 「실행되는 검사」라는 설명과 정면으로 어긋난다.
  //   코드가 소유한 조건은 밖에서 못 바꾼다 — 밖에서 오는 것은 질의 결과 하나뿐이다.
  const allTrue = Object.fromEntries(RESTORE_CONDITIONS.map(([k]) => [k, true]));
  for (const forged of [{ state: allTrue }, allTrue, { state: { ...allTrue, extra: true } },
                        { state: allTrue, allowed: true, restoreAllowed: true }]) {
    const r = restoreGate(forged);
    assert.equal(r.preflightPassed, false, t("T7-b: 손으로 만든 상태 객체로 사전점검을 통과했다"));
    assert.equal(r.restoreAllowed, false, t("T7-b: 손으로 만든 상태 객체로 복원이 허용됐다"));
    assert.throws(() => beginRestore(forged), /RESTORE_FORBIDDEN|금지/,
      t("T7-b: 손으로 만든 상태 객체로 복원 절차가 시작됐다"));
  }
  // 밖에서 온 값이 **덮는 것은 질의 조건 하나뿐**이고, 그것도 거짓 쪽으로만 쓰인다.
  assert.ok(restoreGate({ state: allTrue }).missing.some((x) => x.startsWith("oldDeployments")),
    t("T7-b: 코드가 소유한 미충족 조건이 인자로 지워졌다"));
  assert.equal(RESTORE_CONDITIONS.length, 9, t("T7: 금지 해제 조건이 9개가 아니다"));
  // 지금 상태에서 참이라고 적힌 것만 참이다. **참이 아닌 것을 참으로 적지 않는다.**
  // ✅ 결정 A′ 로 drain 3종은 구현됐다.
  for (const k of ["globalDrain", "drainQueryable", "userDataDrain"]) {
    assert.equal(RESTORE_STATE[k], true, t(`T7: ${k} 이 구현됐는데 false 로 적혀 있다`));
  }
  // ⛔ 남은 셋. **이것들이 지금 복원을 막는 이유 전부다.**
  assert.equal(RESTORE_STATE.noActiveLeases, false,
    t("T7: 질의하지 않고 noActiveLeases 가 참으로 적혀 있다 — 이 값은 코드가 아니라 DB 에서 와야 한다"));
  assert.equal(RESTORE_STATE.oldDeployments, false, t("T7: 옛 배포 차단이 증명됐다고 적혀 있다"));
  assert.equal(RESTORE_STATE.regressionTests, false, t("T7: T8 이 아직 「거부됨」이 아닌데 통과로 적혀 있다"));
  for (const k of ["noActiveLeases", "oldDeployments", "regressionTests"]) {
    assert.ok(g.missing.some((x) => x.startsWith(k)), t(`T7: 미충족 사유에 ${k} 가 없다`));
  }
  // ★ **질의 결과로만 참이 된다.** 임차증이 0건이면 참, 하나라도 있으면 거짓.
  {
    const e2 = makeEnv();
    assert.equal((await drainReport(e2)).state.noActiveLeases, true,
      t("T7: 임차증이 0건인데 noActiveLeases 가 거짓이다"));
    const l = await acquireLease(e2);
    assert.equal((await drainReport(e2)).state.noActiveLeases, false,
      t("T7: 임차증이 살아 있는데 noActiveLeases 가 참이다"));
    await releaseLease(e2, l);
    assert.equal((await drainReport(e2)).state.noActiveLeases, true, t("T7: 해제 뒤에도 거짓이다"));
  }
}

// ══ H. 재개방 판정 · 정리 ════════════════════════════════════════════════
{
  const env = makeEnv();
  const A = await mkUser(env, "reopen-a");
  const uid = A.uid;
  // 되살아난 상태를 흉내낸다 — 계정과 딸린 행이 전부 있고, 그 사람의 **확정 표식**이 ledger 에 있다.
  env.DB._db.exec(`INSERT INTO books (user_id,words,nickname,version,updated_at) VALUES ('${uid}','[]','',0,0)`);
  const mark = await deletionMark(env, uid);
  env.LEDGER._db.exec(
    `INSERT INTO deletions (mark, key_version, pending_at, confirmed_at, pending_alert_at, expires_at)
     VALUES ('${mark}', 1, 1, ${Date.now() - 1000}, ${Date.now() + 1e6}, ${Date.now() + 1e6})`);
  // 진짜 삭제 경로는 표식과 **키 검사값**을 함께 남긴다(ledger.js `markPending`). 표식만 손으로
  // 넣으면 「지금 키가 그때 그 키인지 모른다」가 되어 정당하게 거부된다(2026-08-19 · 재현 R4).
  await rememberDeletionKey(env);
  // 복원 중이라는 뜻의 상태. 여기서만 「다시 열어도 되나」가 뜻을 갖는다.
  await setMode(env, "restore_closed");

  // ── H1. 계정이 살아 있으면 열 수 없다. 대상 집합은 **보고서가 직접 만든다.**
  let rep = await reopenReport(env);
  assert.equal(rep.targets, 1, t("H1: 확정 표식이 있는 되살아난 계정을 재삭제 대상으로 못 찾았다"));
  assert.equal(rep.canReopen, false, t("H1: 계정이 살아 있는데 읽기를 열 수 있다고 한다"));
  assert.equal(rep.stillAlive, 1, t("H1: 살아 있는 계정을 못 셌다"));
  await assert.rejects(() => setMode(env, "open"), /살아 있다|잔여/,
    t("H1: 재삭제가 안 끝났는데 setMode 가 읽기를 열었다"));

  // ── H1-b. ★ **손으로 만든 판정으로는 열 수 없다.**
  //   예전에는 `reopenReport(env, { targets: [] })` 하나면 잔여 0 · 살아 있는 계정 0 이라
  //   **canReopen: true** 가 나왔다 — 아무것도 확인하지 않고 읽기를 다시 여는 길이다.
  //   지금 `setMode` 는 보고서를 **받지 않는다**: 그 자리에서 다시 판정한다.
  //   ⚠️ 2026-08-19 에 한 겹 더 벗겼다: `markFns` 인자도 없앴다. 남아 있던 동안에는
  //      **상수를 돌려주는 함수 하나**로 재삭제 대상이 0 이 되어 그대로 열렸다(재현 R2 ·
  //      test-reaudit R2 가 그 전수 표를 잰다). 여기서는 「무엇을 넘겨도 무시된다」만 고정한다.
  for (const forged of [{ canReopen: true }, { canReopen: true, epoch: rep.epoch, at: Date.now() },
                        { reopen: { canReopen: true } }, { targets: [] }, { targets: [uid] },
                        { markFns: [] }, { markFns: [() => "언제나같은값"] }]) {
    await assert.rejects(() => setMode(env, "open", forged),
      /살아 있다|잔여/, t("H1-b: 손으로 만든 판정·빈 목록으로 읽기가 열렸다"));
    assert.equal((await reopenReport(env, forged)).canReopen, false,
      t("H1-b: 호출자가 넘긴 인자로 재개방 판정이 통과했다"));
  }

  // ── H1-c. 미확정 표식이 남아 있으면 열 수 없다. **개수가 아니라 존재가 판정이다.**
  env.LEDGER._db.exec(
    `INSERT INTO deletions (mark, key_version, pending_at, pending_alert_at, expires_at)
     VALUES ('m-open', 1, 1, 1, ${Date.now() + 1e6})`);
  env.DB._db.exec(`DELETE FROM users WHERE id = '${uid}'`);
  rep = await reopenReport(env);
  assert.equal(rep.openPending, 1, t("H1-c: 미확정 표식을 못 셌다"));
  assert.equal(rep.canReopen, false, t("H1-c: 미확정 표식이 남았는데 읽기를 연다"));
  await assert.rejects(() => setMode(env, "open"), /미확정/, t("H1-c: setMode 가 그대로 열었다"));
  env.LEDGER._db.exec("DELETE FROM deletions WHERE mark = 'm-open'");

  // ── H1-d. stale 임차증이 있으면 열 수 없다(만료는 해제가 아니다).
  env.LEDGER._db.prepare(
    "INSERT INTO write_leases (lease_id, epoch, started_at, expires_at) VALUES (?,?,?,?)")
    .run("stale-reopen", 1, Date.now() - 3600e3, Date.now() - 1800e3);
  rep = await reopenReport(env);
  assert.equal(rep.canReopen, false, t("H1-d: stale 임차증이 있는데 읽기를 연다"));
  assert.ok(rep.why.some((w) => /임차증/.test(w)), t("H1-d: 이유에 임차증이 없다"));
  env.LEDGER._db.exec("DELETE FROM write_leases WHERE lease_id = 'stale-reopen'");

  // ── H1-e. 전부 정리되면 열린다. **막는 쪽만 재면 「영영 안 열리는」 회귀를 못 잡는다.**
  rep = await reopenReport(env);
  assert.equal(rep.canReopen, true, t("H1-e: 다 지웠는데 읽기를 못 연다: " + rep.why.join(" · ")));
  assert.deepEqual(rep.leftovers, { sessions: 0, books: 0, invite_codes: 0, friendships: 0 },
    t("H1-e: CASCADE 잔여가 남았다"));
  assert.equal((await setMode(env, "open")).mode, "open",
    t("H1-e: 사전점검을 통과했는데 setMode 가 안 열었다"));
  // ⚠️ `maintenance` → `open` 은 이 자물쇠와 무관하다. 막으려는 것은 **읽기 노출**이지
  //    유지보수 해제가 아니다.
  await setMode(env, "maintenance");
  assert.equal((await setMode(env, "open")).mode, "open", t("H1-e: 유지보수 해제까지 막혔다"));

  // 만료 정리는 **confirmed 만** 지운다. 조건이 빠지면 여기서 걸린다.
  // ⚠️ **조건이 넷이다**(2026-08-26 · H4). 여기서는 옛 두 가지(확정 여부·보유기간)만 재고,
  //    복원 창과 백업 inventory 는 아래 T92 가 전수로 잰다 — 그래서 이 env 는 `D1_PLAN` 이
  //    `free`(창 7일)이고 확정 시각을 그보다 훨씬 과거로 둔다.
  const now = Date.now();
  const long = 90 * 86400e3;
  env.D1_PLAN = "free";
  const ins = (mark, confirmed) => env.LEDGER._db.exec(
    `INSERT INTO deletions (mark, key_version, pending_at, confirmed_at, pending_alert_at, expires_at)
     VALUES ('${mark}', 1, 1, ${confirmed}, ${now - 1}, ${now - 1})`);
  ins("m-old", now - long);   // 확정됨 · 만료됨 · 복원 창 밖 → 지운다
  ins("m-pend", "NULL");      // 확정 안 됨 · 만료됨 → ⛔ 지우지 않는다
  const removed = await sweepConfirmed(env, now);
  assert.equal(removed, 1, t("H2: 만료된 confirmed 가 안 지워졌다"));
  assert.equal(lcount(env, "WHERE mark = 'm-pend'"), 1,
    t("H2: ⛔ 만료된 pending 을 지웠다 — 복원 때 그 사람이 되살아나고 아무도 모른다"));
  assert.equal(await pendingAlertCount(env, now), 1, t("H2: 확정 안 된 pending 을 못 셌다"));
}

// ══ T92 — 삭제 표식은 **시간만으로** 지워지지 않는다 (2026-08-26 · H4) ══
//
// ⛔ 왜 생겼나: 2026-08-26 까지 조건은 `confirmed_at IS NOT NULL AND expires_at < now` 뿐이었다.
//    표식의 쓸모는 「복원으로 되살아난 계정을 다시 지우는 것」인데, **되살릴 수 있는 원본**은
//    시간이 아니라 ① D1 Time Travel 창 ② 아직 살아 있는 백업 사본이다. 둘 중 하나라도 남아
//    있는데 표식을 지우면, 그 원본으로 복원하는 순간 그 사람이 되살아나고 **다시 지울 근거가
//    사라진다.** 15일은 사용자가 정한 **최소 보유기간**이지 삭제 조건이 아니다.
{
  const MARK = "t92";
  const now = Date.now();
  const day = 86400e3;
  // 확정 시각을 60일 전으로 둔다 — Free(7일)에서도 Paid(30일)에서도 창 **밖**이다.
  // 그래야 백업 조건만 따로 잴 수 있다.
  const confirmedAt = now - 60 * day;
  const seed = (env) => env.LEDGER._db.exec(
    `INSERT INTO deletions (mark, key_version, pending_at, confirmed_at, pending_alert_at, expires_at)
     VALUES ('${MARK}', 1, 1, ${confirmedAt}, ${now - 1}, ${now - 1})`);
  // ⚠️ `ready` 는 **대조에 필요한 값이 전부** 있어야 한다(표의 CHECK — 2026-08-27 에 넓혔다).
  //    여기서 채워 넣는 이유는 그 제약이 진짜로 걸려 있기 때문이다 — 안 채우면 INSERT 자체가
  //    실패한다. 즉 「크기·해시·세대·키 지문을 모르는 채 올라간」 객체는 `ready` 가 될 수 없다.
  const backup = (env, id, snapAt, status, deletedAt = "NULL") => env.LEDGER._db.exec(
    `INSERT INTO backups (backup_id, snapshot_at, created_at, status, deleted_at,
                          main_db_hash, ledger_db_hash, object_key, object_bytes, object_hash,
                          maintenance_epoch, key_fingerprint)
     VALUES ('${id}', ${snapAt}, ${snapAt}, '${status}', ${deletedAt}, 'h1', 'h2', 'k', 1, 'oh',
             1, 'fp')`);
  const left = (env) => env.LEDGER._db.prepare(
    "SELECT COUNT(*) n FROM deletions WHERE mark = ?").get(MARK).n;

  // ── T92-a. ★ 아무 백업도 없고 창도 지났으면 **지운다**(막는 쪽만 재면 회귀를 못 잡는다).
  {
    const env = makeEnv({ D1_PLAN: "free" }); seed(env);
    assert.equal(await sweepConfirmed(env, now), 1, t("T92-a: 지울 수 있는 표식을 안 지웠다"));
    assert.equal(left(env), 0, t("T92-a: 표식이 남았다"));
  }

  // ── T92-b. ⛔ **복원 창 안**이면 보유기간이 지나도 남긴다.
  //    확정을 3일 전으로 두고 `expires_at` 은 이미 지난 값이다 — 옛 조건이라면 지워졌다.
  {
    const env = makeEnv({ D1_PLAN: "free" });
    env.LEDGER._db.exec(
      `INSERT INTO deletions (mark, key_version, pending_at, confirmed_at, pending_alert_at, expires_at)
       VALUES ('${MARK}', 1, 1, ${now - 3 * day}, ${now - 1}, ${now - 1})`);
    assert.equal(await sweepConfirmed(env, now), 0,
      t("T92-b: ⛔ Time Travel 로 되돌릴 수 있는 구간의 표식을 지웠다"));
  }

  // ── T92-c. ⛔ **요금제를 모르면 가장 긴 창**을 쓴다. 15일 상수만 믿는 경로를 막는다.
  //    확정 20일 전 — Free(7일)면 지워지지만 Paid(30일)·모름이면 남아야 한다.
  for (const [plan, expect] of [["free", 1], ["paid", 0], [undefined, 0], ["gold", 0]]) {
    const env = makeEnv(plan === undefined ? {} : { D1_PLAN: plan });
    env.LEDGER._db.exec(
      `INSERT INTO deletions (mark, key_version, pending_at, confirmed_at, pending_alert_at, expires_at)
       VALUES ('${MARK}', 1, 1, ${now - 20 * day}, ${now - 1}, ${now - 1})`);
    assert.equal(await sweepConfirmed(env, now), expect,
      t(`T92-c: D1_PLAN=${plan} 에서 삭제 판정이 틀렸다 — 모르는 값은 가장 긴 창이어야 한다`));
  }
  assert.equal(TIME_TRAVEL_DAYS.free, 7, t("T92-c: Free 창이 7일이 아니다"));
  assert.equal(TIME_TRAVEL_DAYS.paid, 30, t("T92-c: Paid 창이 30일이 아니다"));
  assert.equal(restoreWindow({ D1_PLAN: "free" }), 7 * day, t("T92-c: free 창 계산이 틀렸다"));
  assert.equal(restoreWindow({}), 30 * day, t("T92-c: 미설정이 가장 긴 창으로 안 떨어진다"));

  // ── T92-d. ⛔ **삭제 이전에 찍힌 백업**이 살아 있으면 남긴다(상태 전부).
  //    `pending`·`uploaded`·`failed` 는 「객체가 있는지 **모른다**」다 — 모름은 삭제 허가가 아니다.
  for (const st of ["pending", "uploaded", "ready", "failed"]) {
    const env = makeEnv({ D1_PLAN: "free" }); seed(env);
    backup(env, "b-" + st, confirmedAt - day, st);
    assert.equal(await sweepConfirmed(env, now), 0,
      t(`T92-d: ⛔ status=${st} 인 백업이 살아 있는데 표식을 지웠다`));
    assert.equal(await coveringBackups(env, confirmedAt), 1,
      t(`T92-d: status=${st} 백업을 덮는 것으로 안 셌다`));
  }

  // ── T92-e. **삭제 이후**에 찍힌 백업은 막지 않는다. 그 계정은 이미 없었다.
  {
    const env = makeEnv({ D1_PLAN: "free" }); seed(env);
    backup(env, "b-after", confirmedAt + day, "ready");
    assert.equal(await coveringBackups(env, confirmedAt), 0, t("T92-e: 삭제 후 백업을 덮는 것으로 셌다"));
    assert.equal(await sweepConfirmed(env, now), 1, t("T92-e: 삭제 후 백업이 표식을 막았다"));
  }

  // ── T92-f. 객체가 **실제로 없음을 확인한** 백업만 막지 않는다.
  {
    for (const [st, del, expect] of [["deleted", now - day, 1], ["aborted", "NULL", 1],
                                     ["ready", "NULL", 0]]) {
      const env = makeEnv({ D1_PLAN: "free" }); seed(env);
      backup(env, "b-f", confirmedAt - day, st, del);
      assert.equal(await sweepConfirmed(env, now), expect,
        t(`T92-f: status=${st} deleted_at=${del} 에서 판정이 틀렸다`));
    }
  }

  // ── T92-g. ⛔ **inventory 를 못 읽으면 지우지 않는다.** 「모른다」는 「백업이 없다」가 아니다.
  //    표를 통째로 없애 질의가 실패하게 만든다 — 그러면 sweep 은 **던져야** 한다.
  {
    const env = makeEnv({ D1_PLAN: "free" }); seed(env);
    env.LEDGER._db.exec("DROP TABLE backups");
    await assert.rejects(() => sweepConfirmed(env, now),
      t("T92-g: ⛔ inventory 를 못 읽는데 조용히 지웠다(또는 조용히 넘어갔다)"));
    assert.equal(left(env), 1, t("T92-g: inventory 를 못 읽었는데 표식이 사라졌다"));
  }

  // ── T92-h. (PWA-4 묶음 4-0 · 설계서 §9-2 ㄹ) **버림 행은 막지 않는다** — 되살리기는 버리지 않은
  //    세대만 허용하므로 되살릴 수 없는 사본이다. 막는 것으로 세면 그 행이 **영영** 표식 청소를 막는다.
  //    ⚠️ 지운 시각은 비어 있다 — 버림 행은 객체를 지운 뒤에도 그 칸을 채우지 않는다(계속 다시 본다).
  {
    const env = makeEnv({ D1_PLAN: "free" }); seed(env);
    env.LEDGER._db.exec(
      `INSERT INTO backups (backup_id, snapshot_at, created_at, status, discarded_at, object_key)
       VALUES ('b-x', ${confirmedAt - day}, ${confirmedAt - day}, 'discarded', ${now - day}, 'k')`);
    assert.equal(await coveringBackups(env, confirmedAt), 0, t("T92-h: ★ 버림 행을 덮는 백업으로 셌다"));
    assert.equal(await sweepConfirmed(env, now), 1, t("T92-h: ★ 버림 행이 표식 청소를 막았다"));
  }
}

// ══ T78 — fencing 과 확정의 **일회성** (2026-08-22 · 돌연변이 M21·M22 생존) ══
//
// ⛔ 왜 생겼나: T5 는 `markConfirmed` 의 fencing 만 쟀다. 그래서 두 가지가 검사 밖에 있었다.
//    ① `markPending` 의 fencing 을 **항상 참**으로 바꿔도 스위트가 통과했다(M21)
//    ② `markConfirmed` 에서 `confirmed_at IS NULL` 을 빼도 통과했다(M22)
//    ①이 열리면 유지보수로 전환한 뒤에도 살아남은 요청이 표식을 계속 더한다 — 전환이
//    「막기 시작했다」가 아니라 「막았다고 적어 뒀다」가 된다.
//    ②가 열리면 확정이 올 때마다 `expires_at` 이 뒤로 밀려 **보유기간이 사실상 무한**이 된다.
{
  // ── T78-a. ★ 옛 epoch 의 lease 로는 **pending 도** 못 남긴다.
  {
    const env = makeEnv();
    const A = await mkUser(env, "t78a");
    const lease = await acquireLease(env);
    assert.ok(lease, t("T78-a: 열려 있는데 lease 를 못 땄다"));
    // 전환으로 epoch 를 올린다. 이 lease 는 그 순간 옛 epoch 가 된다.
    await setMode(env, "maintenance");
    assert.equal(await leaseAlive(env, lease), false, t("T78-a: 옛 epoch 의 lease 가 살아 있다"));
    const before = lcount(env);
    const mark = await deletionMark(env, A.uid);
    assert.equal(await markPending(env, lease, mark), false,
      t("T78-a: 옛 epoch 의 lease 로 pending 표식이 남았다 — fencing 이 안 걸린다"));
    assert.equal(lcount(env), before,
      t("T78-a: 막았다면서 ledger 행이 늘었다"));
  }

  // ── T78-b. ★ **확정은 한 번뿐이다.** 두 번째 확정이 보유기간을 뒤로 밀면 안 된다.
  {
    const env = makeEnv();
    const A = await mkUser(env, "t78b");
    const lease = await acquireLease(env);
    const mark = await deletionMark(env, A.uid);
    assert.ok(await markPending(env, lease, mark), t("T78-b: pending 을 못 남겼다"));
    const t0 = Date.now();
    assert.equal(await markConfirmed(env, lease, mark, t0), true, t("T78-b: 첫 확정이 실패했다"));
    const first = lrows(env, "SELECT confirmed_at, expires_at FROM deletions WHERE mark = ?", mark)[0];
    // 같은 표식을 다시 확정하려 한다. **거짓이어야 하고 행이 그대로여야 한다.**
    // ⚠️ **lease 가 아직 살아 있는 시각을 쓴다.** 처음에는 「한참 뒤」(+10일)를 넣었는데,
    //    그러면 fencing 의 `expires_at > now` 가 먼저 걸려 **다른 이유로 거짓**이 됐다 —
    //    그래서 `confirmed_at IS NULL` 을 지워도 이 단언이 통과했다(돌연변이 M22 생존).
    //    재려는 것이 무엇인지 정확히 겨눈다: **살아 있는 lease 로도 두 번째 확정은 안 된다.**
    const later = t0 + 1000;
    assert.equal(await markConfirmed(env, lease, mark, later), false,
      t("T78-b: 이미 확정된 표식이 다시 확정됐다"));
    const again = lrows(env, "SELECT confirmed_at, expires_at FROM deletions WHERE mark = ?", mark)[0];
    assert.equal(again.confirmed_at, first.confirmed_at, t("T78-b: 확정 시각이 바뀌었다"));
    assert.equal(again.expires_at, first.expires_at,
      t("T78-b: 보유기간이 뒤로 밀렸다 — 확정을 반복하면 영원히 안 지워진다"));
  }

  // ── T78-c. 반대쪽 — 살아 있는 lease 로는 **정상적으로** 남고 확정된다.
  //   막는 쪽만 재면 「늘 거부」로 고쳐도 통과한다.
  {
    const env = makeEnv();
    const A = await mkUser(env, "t78c");
    const lease = await acquireLease(env);
    const mark = await deletionMark(env, A.uid);
    assert.equal(await markPending(env, lease, mark), true, t("T78-c: 정상 상태인데 pending 이 안 남았다"));
    assert.equal(await markConfirmed(env, lease, mark), true, t("T78-c: 정상 상태인데 확정이 안 됐다"));
  }
}

// ══ J. drain 증거가 mode·epoch·신규 lease 와 결속돼 있나 (T82) ═══════════
//
// 고치기 전(재현): `markDrained()` 는 `activeLeases()` 를 **읽은 뒤** 조건 없는
// `UPDATE maintenance SET drained_at = ?` 를 던졌고, `acquireLease()` 는 `drained_at` 을
// 보지 않았으며, `reconcile()` 도 보지 않았다. 그래서 넷이 한꺼번에 성립했다:
//   ① `mode='open'` 인 채로 drained_at 이 적혔다 — 요청이 자유롭게 도는 상태의 「멈췄다」
//   ② lease 0 을 읽은 직후 다른 운영자가 전환해도 그 값이 새 epoch 에 그대로 적혔다
//   ③ 적힌 직후 신규 임차증이 나가 증거가 **그 자리에서** 거짓이 됐다
//   ④ 증거가 없어도 reconcile 이 승격 판정을 돌렸다
// 실측 출력: `markDrained -> {"drained":true}` · 게이트 `{"mode":"open","drained_at":<수>}` ·
//            drain 인증 뒤 `acquireLease -> <uuid>` · `drainState -> {"open":1,"drained":false}`
{
  // ── T82-a. **open 에서는 거부한다.** 「지금 아무 요청도 안 왔다」는 「멈췄다」가 아니다.
  {
    const env = makeEnv();
    const r = await markDrained(env);
    assert.equal(r.drained, false, t("T82-a: open 모드인데 drain 인증이 통과했다"));
    const g = lrows(env, "SELECT mode, drained_at FROM maintenance WHERE id = 1")[0];
    assert.equal(g.drained_at, null,
      t("T82-a: open 인데 drained_at 이 적혔다 — 요청이 도는 상태의 「멈췄다」는 거짓 증거다"));
  }

  // ── T82-b. **활성 lease 가 있으면 거부하고 아무것도 안 적는다.**
  {
    const env = makeEnv();
    await setMode(env, "maintenance");
    const lease = await acquireLease(env);
    assert.ok(lease, t("T82-b: maintenance 에서 임차증을 못 땄다"));
    const r = await markDrained(env);
    assert.equal(r.drained, false, t("T82-b: lease 가 살아 있는데 drain 됐다고 한다"));
    assert.equal(lrows(env, "SELECT drained_at FROM maintenance WHERE id = 1")[0].drained_at, null,
      t("T82-b: 거부했다면서 drained_at 이 적혔다"));
  }

  // ── T82-b2. ★ **읽은 뒤·쓰기 전에 임차증이 생기면 그 문장이 실패한다.**
  //   위 b 는 「시작할 때 이미 있었다」를 잰다. 그것만 재면 `activeLeases()` 라는 **앞선 읽기**
  //   하나로 통과하고, `NOT EXISTS (write_leases)` 를 UPDATE 에서 빼도 살아남는다(실측:
  //   그 변이가 M29 로 생존했다). 재려는 것은 **읽기와 쓰기 사이의 창**이다.
  {
    const env = makeEnv();
    await setMode(env, "maintenance");
    // `activeLeases()` 가 던지는 그 SELECT 가 끝나는 순간에 다른 요청이 들어온 상황을 만든다.
    let armed = true;
    const real = env.LEDGER.prepare.bind(env.LEDGER);
    env.LEDGER = { ...env.LEDGER, prepare: (sql) => {
      const st = real(sql);
      if (!armed || !/COUNT\(\*\) AS open/.test(sql)) return st;
      const first = st.first.bind(st);
      return { ...st, bind: (...a) => { st.bind(...a); return st === null ? st : Object.assign({}, st, {
        first: async (...c) => { const r = await first(...c); armed = false;
          await acquireLease(env, LEASE_MODES_REQUEST); return r; } }); } };
    } };
    const r = await markDrained(env);
    assert.equal(r.drained, false,
      t("T82-b2: 읽은 뒤 임차증이 생겼는데 drain 이 인증됐다 — 읽기와 쓰기 사이가 창이다"));
    assert.equal(lrows(env, "SELECT drained_at FROM maintenance WHERE id = 1")[0].drained_at, null,
      t("T82-b2: 그 사이에 들어온 작업이 있는데 drained_at 이 적혔다"));
  }

  // ── T82-c. **lease 0 을 읽은 뒤 게이트가 바뀌면 CAS 로 실패한다.**
  //   `markDrained` 가 읽은 mode·epoch 을 UPDATE 조건에 넣지 않으면, 사람이 본 근거와
  //   실제 상태가 갈린 채로 증거가 적힌다.
  //   ⚠️ **운영 코드에 테스트용 인자를 만들지 않는다.** 처음에는 `markDrained(env, now, {gate})`
  //      로 낡은 게이트를 밀어넣게 짰는데, 이 저장소는 「판정에 쓰는 값을 인자로 받는」 무늬로
  //      두 번 뚫렸다(`restoreGate(state)` · `reopenReport(markFns)`). 그래서 경합은
  //      **저장소 계층을 가로채서** 만든다 — T82-b2 와 같은 방법이다.
  {
    const env = makeEnv();
    await setMode(env, "maintenance");
    // lease 수를 읽은 직후 다른 운영자가 전환한 상황: epoch 이 한 칸 움직인다.
    let armed = true;
    const real = env.LEDGER.prepare.bind(env.LEDGER);
    env.LEDGER = { ...env.LEDGER, prepare: (sql) => {
      const st = real(sql);
      if (!armed || !/COUNT\(\*\) AS open/.test(sql)) return st;
      const first = st.first.bind(st);
      return Object.assign({}, st, {
        bind: (...a) => { st.bind(...a); return Object.assign({}, st, {
          first: async (...c) => {
            const r = await first(...c);
            armed = false;
            // 게이트만 한 칸 움직인다(임차증은 그대로 0이다) — 재려는 것이 **CAS** 다.
            env.LEDGER._db.prepare("UPDATE maintenance SET epoch = epoch + 1 WHERE id = 1").run();
            return r;
          } }); },
      });
    } };
    const r = await markDrained(env);
    assert.equal(r.drained, false,
      t("T82-c: 판정 뒤 게이트가 바뀌었는데 drain 이 기록됐다 — CAS 가 없다"));
    assert.equal(lrows(env, "SELECT drained_at FROM maintenance WHERE id = 1")[0].drained_at, null,
      t("T82-c: CAS 가 실패했는데 drained_at 이 적혔다"));
  }

  // ── T82-d. **drain 이 인증된 epoch 에서는 신규 임차증이 안 나간다.**
  //   여기가 위 ③ 이다 — 증거를 적은 다음 순간에 새 작업이 들어오면 증거는 이미 거짓이다.
  {
    const env = makeEnv();
    await setMode(env, "maintenance");
    assert.equal((await markDrained(env)).drained, true, t("T82-d: 조용한 maintenance 에서 drain 이 거부됐다"));
    assert.equal(await acquireLease(env, LEASE_MODES_REQUEST), null,
      t("T82-d: drain 인증 뒤에 요청 임차증이 나갔다 — 증거가 그 자리에서 거짓이 됐다"));
    assert.equal(await acquireLease(env, LEASE_MODES_CLEANUP), null,
      t("T82-d: drain 인증 뒤에 정리 크론 임차증이 나갔다"));
    assert.equal((await drainState(env)).drained, true, t("T82-d: 증거를 적었는데 drain 이 깨졌다"));
  }

  // ── T82-e. **모드 전환은 이전 증거를 무효화한다.** 새 epoch 에서는 다시 인증해야 하고,
  //   그래야 임차증이 다시 나간다(막는 쪽만 재면 「늘 거부」로 고쳐도 통과한다).
  {
    const env = makeEnv();
    await setMode(env, "maintenance");
    await markDrained(env);
    await setMode(env, "open");
    assert.equal(lrows(env, "SELECT drained_at FROM maintenance WHERE id = 1")[0].drained_at, null,
      t("T82-e: 모드를 옮겼는데 옛 drain 증거가 남았다"));
    assert.ok(await acquireLease(env, LEASE_MODES_REQUEST),
      t("T82-e: 증거가 무효화됐는데 임차증이 계속 막힌다"));
  }

  // ── T82-f. **증거가 없으면 reconcile 이 거부한다.** reconcile 은 두 DB 를 페이지 단위로
  //   훑어서 한 문장으로 못 만든다 — 훑는 동안 계정이 바뀌지 않았다는 근거가 drain 증거다.
  {
    const env = makeEnv();
    const A = await mkUser(env, "t82f");
    const lease = await acquireLease(env);
    const mark = await deletionMark(env, A.uid);
    await markPending(env, lease, mark);
    await releaseLease(env, lease);
    await setMode(env, "maintenance");
    env.DB._db.exec(`DELETE FROM users WHERE id = '${A.uid}'`);
    const no = await reconcile(env);
    assert.equal(no.ok, false, t("T82-f: drain 증거 없이 승격 판정이 돌았다"));
    assert.match(no.why, /drain/, t("T82-f: 거부 사유가 drain 증거가 아니다"));
    assert.equal(lrows(env, "SELECT confirmed_at FROM deletions WHERE mark = ?", mark)[0].confirmed_at, null,
      t("T82-f: 거부했는데 승격됐다"));
    // 반대쪽 — 인증하면 돈다.
    assert.equal((await markDrained(env)).drained, true, t("T82-f: 조용한데 drain 인증이 거부됐다"));
    const yes = await reconcile(env);
    assert.equal(yes.ok, true, t("T82-f: 증거가 있는데 reconcile 이 거부됐다"));
    assert.equal(yes.promoted, 1, t("T82-f: 승격이 안 일어났다"));
  }

  // ── T82-g. **증거가 있어도 복원은 계속 금지다.** drain 은 사전점검의 한 줄일 뿐이다.
  {
    const env = makeEnv();
    await setMode(env, "maintenance");
    await markDrained(env);
    const pre = await restorePreflight(env);
    assert.equal(pre.restoreAllowed, false, t("T82-g: drain 을 인증했더니 복원이 허용됐다"));
    assert.equal(pre.preflightPassed, false, t("T82-g: 미충족 조건이 남았는데 사전점검을 통과했다"));
  }
}

// ══ T87. lease context — epoch 은 **ledger 가 발급한다** ═══════════════════
//
// 원칙 5(2026-08-25 사용자 지시): 호출자가 epoch 을 임의로 지정하거나 위조할 수 없어야 한다.
// 고치기 전: `acquireLease()` 는 **문자열 lease_id 하나**만 돌려줬다. 그래서 주 D1 쓰기·읽기가
// 자기 epoch 을 알 방법이 없었고, 구조적 fencing 을 걸려면 호출자가 epoch 을 따로 읽어
// 인자로 넘겨야 했다 — 그 인자가 곧 우회로다(위협 42·44 와 같은 무늬).
{
  const env = makeEnv();

  // ── 발급된 epoch 은 maintenance 행과도, 실제 lease 행과도 같다.
  const epochNow = () => env.LEDGER._db.prepare("SELECT epoch FROM maintenance WHERE id = 1").get().epoch;
  const g0 = epochNow();
  const l0 = await acquireLease(env);
  assert.ok(l0 && typeof l0 === "object", t("T87: lease context 가 객체가 아니다"));
  assert.equal(typeof l0.id, "string", t("T87: lease id 가 문자열이 아니다"));
  assert.equal(l0.epoch, g0, t("T87: 발급 epoch 이 maintenance 행과 다르다"));
  assert.equal(l0.epoch,
    env.LEDGER._db.prepare("SELECT epoch FROM write_leases WHERE lease_id = ?").get(l0.id).epoch,
    t("T87: 돌려준 epoch 이 실제 행의 epoch 과 다르다"));

  // ── 전환하면 새 lease 는 새 epoch 을 달고, 옛 lease 는 죽는다.
  await setMode(env, "maintenance");
  const l1 = await acquireLease(env);
  assert.ok(l1.epoch > l0.epoch, t("T87: 전환 뒤 발급 epoch 이 안 올랐다"));
  assert.equal(await leaseAlive(env, l0), false, t("T87: 옛 epoch lease 가 아직 살아 있다"));
  assert.equal(await leaseAlive(env, l1), true, t("T87: 새 epoch lease 가 죽어 있다"));
  await releaseLease(env, l0);
  await releaseLease(env, l1);
  env.LEDGER._db.prepare("UPDATE maintenance SET mode = 'open' WHERE id = 1").run();

  // ── ★ 손으로 만든 값은 통과하지 못한다. 문자열을 조용히 받아 주면 그 경로만 epoch 을
  //    모르는 채 남고, epoch 을 모르면 주 D1 fencing 을 걸 수 없다.
  const good = await acquireLease(env);
  for (const [label, bad] of [
    ["문자열 lease_id", good.id],
    ["null", null],
    ["epoch 없음", { id: good.id }],
    ["epoch 이 문자열", { id: good.id, epoch: "1" }],
    ["epoch 이 소수", { id: good.id, epoch: 1.5 }],
    ["id 가 없음", { epoch: 1 }],
  ]) {
    for (const [fname, call] of [
      ["leaseAlive", () => leaseAlive(env, bad)],
      ["releaseLease", () => releaseLease(env, bad)],
      ["markPending", () => markPending(env, bad, "m-x")],
      ["markConfirmed", () => markConfirmed(env, bad, "m-x")],
    ]) {
      await assert.rejects(call, /lease context required/,
        t(`T87: ${fname} 가 ${label} 을 받아들였다 — 그 경로는 epoch 을 모른 채 돈다`));
    }
  }
  await releaseLease(env, good);

  // ── ⚠️ epoch 을 인자로 받는 함수가 하나도 없어야 한다. 있으면 그 자리가 우회로다.
  {
    const fs2 = await import("node:fs");
    const src = fs2.readFileSync(new URL("../worker/ledger.js", import.meta.url), "utf8");
    const offenders = [...src.matchAll(/export (?:async )?function (\w+)\(([^)]*)\)/g)]
      .filter(([, , args]) => /lease/i.test(args) && /\bepoch\b/.test(args))
      .map(([, name]) => name);
    assert.deepEqual(offenders, [],
      t(`T87: epoch 을 인자로 받는 함수가 있다: ${offenders.join(", ")}`));
  }
}


// ══ K. 공용 자물쇠(장벽) — PWA-4 묶음 4-0b · 계획서 §9 · 설계서 §9-2 ㄹ · 규칙 [R-BK-3] · [R-BK-4] ══
//
// 결정1-가: 자물쇠는 지금 점검 전환(점검으로 돌리기 → 진행 중 일 비우기) 위에 얹는다.
// 결정2-가: 넘겨받기는 죽은 주인의 **그 세대** 사본만 버린다.
{
  const gate = (env) => lrows(env, "SELECT mode, epoch, drained_at, barrier_kind, barrier_owner,"
    + " barrier_expires_at, barrier_generation FROM maintenance WHERE id = 1")[0];
  const NOW = 1_800_000_000_000;
  const TTL = 600e3;

  // ── 장벽-1. 열림에서 잡으면 세대가 오르고, 점검으로 돌고, 비움 확인까지 간다.
  {
    const env = makeEnv();
    const r = await acquireBarrier(env, { kind: "backup", owner: "run-a", ttlMs: TTL, now: NOW });
    assert.equal(r.ok, true, t("장벽-1: 열림에서 자물쇠를 못 잡았다 " + JSON.stringify(r)));
    assert.equal(r.generation, 1, t("장벽-1: 세대가 1 로 오르지 않았다"));
    assert.equal(r.drained, true, t("장벽-1: 진행 중 일이 없는데 비움 확인이 안 됐다"));
    const g = gate(env);
    assert.equal(g.mode, "maintenance", t("장벽-1: 잡았는데 점검으로 안 돌았다"));
    assert.ok(g.drained_at !== null, t("장벽-1: 비움 표시가 없다"));
    assert.deepEqual([g.barrier_kind, g.barrier_owner, g.barrier_expires_at], ["backup", "run-a", NOW + TTL],
      t("장벽-1: 종류 · 주인 · 만료 시각이 안 적혔다"));
    // 비움 표시가 서면 손님 임차증이 0행이다(점검 중 읽기도 닫힌다 — 계획서 §9 결정 1 의 대가).
    assert.equal(await acquireLease(env, LEASE_MODES_REQUEST), null, t("장벽-1: 자물쇠 뒤에 손님 임차증이 나갔다"));
  }

  // ── 장벽-1b. 비움 표시가 서기 **전**에도 자물쇠가 걸려 있으면 임차증이 안 나간다(읽기까지 닫기 ·
  //    계획서 §11 범위 재검토 2). 진행 중 일이 있으면 비움 표시가 안 서므로 이 틈이 실제로 생긴다.
  for (const kind of ["backup", "migration"]) {
    const env = makeEnv();
    const busy = await acquireLease(env, LEASE_MODES_REQUEST, NOW);
    const r = await acquireBarrier(env, { kind, owner: "run-a", ttlMs: TTL, now: NOW });
    assert.equal(r.ok && r.drained, false, t(`장벽-1b(${kind}): 진행 중 일이 있는데 비움으로 봤다 ` + JSON.stringify(r)));
    assert.equal(gate(env).drained_at, null, t(`장벽-1b(${kind}): 비움 표시가 섰다`));
    assert.equal(await acquireLease(env, LEASE_MODES_REQUEST, NOW), null,
      t(`장벽-1b(${kind}): 비움 표시 전에 자물쇠 아래로 손님 임차증이 나갔다`));
    await releaseLease(env, busy);
    assert.equal((await releaseBarrier(env, { owner: "run-a", generation: r.generation, now: NOW })).ok, true,
      t(`장벽-1b(${kind}): 풀지 못했다`));
    assert.ok(await acquireLease(env, LEASE_MODES_REQUEST, NOW), t(`장벽-1b(${kind}): 풀었는데 임차증이 안 나간다`));
  }

  // ── 장벽-2. 열림이 아니면 잡지 않는다 · 이미 걸려 있으면 두 번째는 진다.
  {
    const env = makeEnv();
    await setMode(env, "maintenance");
    const r = await acquireBarrier(env, { kind: "backup", owner: "run-a", ttlMs: TTL, now: NOW });
    assert.equal(r.ok, false, t("장벽-2: 점검 중인데 자물쇠를 잡았다"));
    assert.equal(gate(env).barrier_generation, 0, t("장벽-2: 못 잡았는데 세대가 올랐다"));

    const env2 = makeEnv();
    const [a, b] = await Promise.all([
      acquireBarrier(env2, { kind: "backup", owner: "run-a", ttlMs: TTL, now: NOW }),
      acquireBarrier(env2, { kind: "migration", owner: "run-b", ttlMs: TTL, now: NOW }),
    ]);
    const wins = [a, b].filter((x) => x.ok);
    assert.equal(wins.length, 1, t("장벽-2: 동시에 둘 다 자물쇠를 잡았다 " + JSON.stringify([a, b])));
    const lost = [a, b].find((x) => !x.ok);
    assert.equal(lost.code, "barrier_lost", t("장벽-2: 진 쪽의 답이 barrier_lost 가 아니다 " + JSON.stringify(lost)));
    assert.equal(gate(env2).barrier_generation, 1, t("장벽-2: 세대가 한 번보다 많이 올랐다"));
  }

  // ── 장벽-3. 잘못된 값으로는 시작하지 않는다(설정 없음).
  {
    const env = makeEnv();
    for (const bad of [{ kind: "nope", owner: "x", ttlMs: TTL }, { kind: "backup", owner: "", ttlMs: TTL },
                       { kind: "backup", owner: "x", ttlMs: 0 }, { kind: "backup", owner: "x" }]) {
      const r = await acquireBarrier(env, { ...bad, now: NOW });
      assert.equal(r.ok, false, t("장벽-3: 잘못된 값으로 잡혔다 " + JSON.stringify(bad)));
      assert.equal(r.code, "config", t("장벽-3: 잘못된 값의 답이 config 가 아니다"));
    }
    assert.equal(gate(env).mode, "open", t("장벽-3: 시작 안 했는데 점검으로 돌았다"));
  }

  // ── 장벽-4. 진행 중 일이 있으면 비움 확인을 안 하고, 끝난 뒤 주인이 다시 부르면 된다.
  {
    const env = makeEnv();
    const lease = await acquireLease(env, LEASE_MODES_REQUEST);
    const r = await acquireBarrier(env, { kind: "backup", owner: "run-a", ttlMs: TTL, now: NOW });
    assert.equal(r.ok, true, t("장벽-4: 자물쇠를 못 잡았다"));
    assert.equal(r.drained, false, t("장벽-4: 진행 중 임차증이 있는데 비움 확인이 됐다"));
    await releaseLease(env, lease);
    const d = await markDrained(env, NOW, { barrier: { owner: "run-a", generation: r.generation } });
    assert.equal(d.drained, true, t("장벽-4: 주인이 다시 부른 비움 확인이 안 됐다 " + JSON.stringify(d)));
  }

  // ── 장벽-5. 「내가 주인이고 세대가 그대로」일 때만 풀린다 · 푼 뒤 열림으로 돌아간다.
  {
    const env = makeEnv();
    const r = await acquireBarrier(env, { kind: "backup", owner: "run-a", ttlMs: TTL, now: NOW });
    const wrong = await releaseBarrier(env, { owner: "run-b", generation: r.generation, now: NOW });
    assert.equal(wrong.ok, false, t("장벽-5: 남이 자물쇠를 풀었다"));
    const stale = await releaseBarrier(env, { owner: "run-a", generation: r.generation - 1, now: NOW });
    assert.equal(stale.ok, false, t("장벽-5: 옛 세대로 자물쇠를 풀었다"));
    assert.equal(gate(env).barrier_owner, "run-a", t("장벽-5: 진 풀기가 칸을 지웠다"));
    const ok = await releaseBarrier(env, { owner: "run-a", generation: r.generation, now: NOW });
    assert.equal(ok.ok, true, t("장벽-5: 주인이 못 풀었다 " + JSON.stringify(ok)));
    const g = gate(env);
    assert.deepEqual([g.mode, g.barrier_kind, g.barrier_owner, g.barrier_expires_at, g.barrier_generation],
      ["open", null, null, null, 1], t("장벽-5: 푼 뒤 모양이 틀리다(세대는 남아야 한다) " + JSON.stringify(g)));
  }

  // ── 장벽-6. 옆문 — 남의 자물쇠가 걸려 있으면 운영 명령이 마지막 쓰기에서 진다.
  //    ⚠️ 표식은 **진짜 흐름으로** 만든다 — 가짜 표식은 키 검사에서 먼저 멈춰 가드까지 안 간다
  //    (첫 판이 그래서 돌연변이 M276 · M277 이 살았다).
  {
    const env = makeEnv();
    const gone = await mkUser(env, "bar-gone"), alive = await mkUser(env, "bar-alive");
    const mGone = await deletionMark(env, gone.uid), mAlive = await deletionMark(env, alive.uid);
    const ls = await acquireLease(env);
    await markPending(env, ls, mGone); await markPending(env, ls, mAlive);
    await releaseLease(env, ls);
    env.DB._db.exec(`DELETE FROM users WHERE id = '${gone.uid}'`);
    const r = await acquireBarrier(env, { kind: "backup", owner: "run-a", ttlMs: TTL, now: Date.now() });
    assert.equal(r.drained, true, t("장벽-6: 준비 — 비움 확인이 안 됐다"));
    await assert.rejects(setMode(env, "open"), t("장벽-6: 남의 자물쇠 중에 점검 전환이 됐다"));
    await assert.rejects(setMode(env, "maintenance"), t("장벽-6: 남의 자물쇠 중에 점검 재전환이 됐다"));
    const d = await markDrained(env, NOW);
    assert.equal(d.drained, false, t("장벽-6: 남의 자물쇠 중에 비움 확인이 됐다"));
    const g = gate(env);
    assert.deepEqual([g.mode, g.barrier_owner, g.barrier_generation], ["maintenance", "run-a", r.generation],
      t("장벽-6: 옆문이 자물쇠 상태를 바꿨다"));
    // 삭제 표식 승격 — 계정이 없는 미확정 표식이 있어도 승격되지 않는다.
    const rec = await reconcile(env);
    assert.equal(rec.promoted, 0, t("장벽-6: 남의 자물쇠 중에 승격했다고 한다 " + JSON.stringify(rec)));
    assert.equal(lcount(env, `WHERE mark = '${mGone}' AND confirmed_at IS NOT NULL`), 0,
      t("장벽-6: ★ 남의 자물쇠 중에 삭제 표식이 승격됐다"));
    // 계정이 살아 있는 미확정 표식(오래된 것)도 지워지지 않는다.
    const rm = await removeStalePending(env, [mAlive], { confirmedByOperator: true });
    assert.equal(lcount(env, `WHERE mark = '${mAlive}'`), 1,
      t("장벽-6: ★ 남의 자물쇠 중에 미확정 표식이 지워졌다 " + JSON.stringify(rm)));
    const rs = await resolveStaleLeases(env, { operatorRef: "ops-2026-12-13", reasonCode: "worker_terminated", now: NOW });
    assert.equal(rs.ok, false, t("장벽-6: 남의 자물쇠 중에 묵은 임차증 해제가 돌았다"));
    assert.equal(gate(env).barrier_owner, "run-a", t("장벽-6: 묵은 임차증 해제가 자물쇠를 건드렸다"));
    assert.equal(lrows(env, "SELECT pending_transition p FROM maintenance WHERE id = 1")[0].p, null,
      t("장벽-6: ★ 남의 자물쇠 중에 묵은 임차증 해제가 문을 물었다"));
  }

  // ── 장벽-7. 넘겨받기 — 사본 자물쇠는 만료 뒤면 사람 확인 없이 · 공사 자물쇠는 사람만 · 만료 전 not_expired.
  {
    const env = makeEnv();
    await acquireBarrier(env, { kind: "backup", owner: "run-a", ttlMs: TTL, now: NOW });
    const early = await takeoverBarrier(env, { owner: "run-b", ttlMs: TTL, now: NOW + TTL });
    assert.deepEqual([early.code, gate(env).barrier_owner], ["not_expired", "run-a"],
      t("장벽-7: ★ 만료 시각이 지나기 전에 사본 자물쇠를 넘겨받았다"));
    for (const ttlMs of [null, undefined, 0]) {
      const x = await takeoverBarrier(env, { owner: "run-b", ttlMs, now: NOW });
      assert.deepEqual([x.code, gate(env).barrier_owner], ["config", "run-a"],
        t("장벽-7: ★ 시간 값이 비었는데 config 가 아니다(만료 전과 겹쳐도 config 가 먼저다) " + JSON.stringify(x)));
    }
    // 공사 쪽 넘겨받기(사람 확인을 준다)가 종류를 읽은 뒤 사본 자물쇠로 바뀌었어도 사본을 버리지 않는다.
    const cross = await takeoverBarrier(env, { owner: "run-b", ttlMs: TTL, now: NOW + TTL + 1, confirmedByOperator: true });
    assert.deepEqual([cross.ok, gate(env).barrier_owner], [false, "run-a"], t("장벽-7: ★ 공사 쪽 넘겨받기가 사본 자물쇠를 가져갔다"));
    const c = await takeoverBarrier(env, { owner: "run-b", ttlMs: TTL, now: NOW + TTL + 1 });
    assert.deepEqual([c.ok, gate(env).barrier_owner], [true, "run-b"], t("장벽-7: 만료 뒤 사본 자물쇠를 못 넘겨받았다 " + JSON.stringify(c)));

    const env2 = makeEnv();
    const m = await acquireBarrier(env2, { kind: "migration", owner: "run-a", ttlMs: TTL, now: NOW });
    const notYet = await takeoverBarrier(env2, { owner: "op", ttlMs: TTL, now: NOW + TTL - 1, confirmedByOperator: true });
    assert.equal(notYet.code, "not_expired", t("장벽-7: 만료 전에 공사 자물쇠를 넘겨받았다 " + JSON.stringify(notYet)));
    const auto = await takeoverBarrier(env2, { owner: "op", ttlMs: TTL, now: NOW + TTL + 1 });
    assert.equal(auto.ok, false, t("장벽-7: 사람 확인 없이 공사 자물쇠를 넘겨받았다"));
    assert.equal(gate(env2).barrier_generation, m.generation, t("장벽-7: 막힌 넘겨받기가 세대를 올렸다"));
  }

  // ── 장벽-8. 넘겨받기는 한 묶음 — 세대 올리기 · 주인 바꾸기 · 그 세대의 사본만 버림으로(결정2-가).
  {
    const env = makeEnv();
    const m = await acquireBarrier(env, { kind: "migration", owner: "run-a", ttlMs: TTL, now: NOW });
    const g0 = m.generation;
    const add = (id, status, gen, extra = "") => env.LEDGER._db.prepare(
      "INSERT INTO backups (backup_id, snapshot_at, created_at, status, barrier_generation, main_db_hash,"
      + " ledger_db_hash, object_key, object_bytes, object_hash, maintenance_epoch, key_fingerprint, deleted_at)"
      + " VALUES (?, 1, 1, ?, ?, 'h', 'h', 'k-' || ?, 1, 'h', 0, 'f', ?)")
      .run(id, status, gen, id, status === "deleted" ? 5 : null);
    for (const s of ["pending", "uploading", "uploaded", "ready", "failed", "aborted", "deleted"]) add("g-" + s, s, g0);
    add("old-ready", "ready", g0 - 1);   // 앞 회차에 정상으로 끝난 사본 — 살아야 한다
    add("no-gen", "ready", null);
    const r = await takeoverBarrier(env, { owner: "op", ttlMs: TTL, now: NOW + TTL + 1, confirmedByOperator: true });
    assert.equal(r.ok, true, t("장벽-8: 만료 뒤 사람이 공사 자물쇠를 못 넘겨받았다 " + JSON.stringify(r)));
    assert.equal(r.generation, g0 + 1, t("장벽-8: 세대가 하나 오르지 않았다"));
    const st = Object.fromEntries(lrows(env, "SELECT backup_id, status, discarded_at FROM backups")
      .map((x) => [x.backup_id, x.status]));
    for (const s of ["pending", "uploading", "uploaded", "ready", "failed"])
      assert.equal(st["g-" + s], "discarded", t(`장벽-8: 죽은 세대의 ${s} 사본이 버려지지 않았다`));
    assert.equal(st["g-aborted"], "aborted", t("장벽-8: 이미 닫힌 중단 사본을 건드렸다"));
    assert.equal(st["g-deleted"], "deleted", t("장벽-8: 이미 닫힌 지워짐 사본을 건드렸다"));
    assert.equal(st["old-ready"], "ready", t("장벽-8: ★ 앞 회차의 정상 사본까지 버렸다(결정2-가 위반)"));
    assert.equal(st["no-gen"], "ready", t("장벽-8: 세대 없는 사본을 버렸다"));
    const g = gate(env);
    assert.deepEqual([g.barrier_owner, g.barrier_generation], ["op", g0 + 1], t("장벽-8: 주인 · 세대가 안 바뀌었다"));
    // 늦게 돌아온 옛 주인의 풀기는 0행이다.
    const late = await releaseBarrier(env, { owner: "run-a", generation: g0, now: NOW });
    assert.equal(late.ok, false, t("장벽-8: 넘겨받은 뒤 옛 주인이 자물쇠를 풀었다"));
    // 둘이 동시에 넘겨받으면 세대는 한 번만 오르고 진 쪽은 takeover_lost 다.
    const env2 = makeEnv();
    await acquireBarrier(env2, { kind: "migration", owner: "run-a", ttlMs: TTL, now: NOW });
    const both = await Promise.all(["op1", "op2"].map((o) =>
      takeoverBarrier(env2, { owner: o, ttlMs: TTL, now: NOW + TTL + 1, confirmedByOperator: true })));
    assert.equal(both.filter((x) => x.ok).length, 1, t("장벽-8: 둘 다 넘겨받았다 " + JSON.stringify(both)));
    assert.equal(both.find((x) => !x.ok).code, "takeover_lost", t("장벽-8: 진 쪽의 답이 takeover_lost 가 아니다"));
    assert.equal(gate(env2).barrier_generation, 2, t("장벽-8: 세대가 한 번보다 많이 올랐다"));
  }

  // ── 장벽-9. 넘겨받기 묶음은 반쪽이 남지 않는다 — 버림 쓰기가 실패하면 주인 · 세대도 그대로다.
  {
    const env = makeEnv();
    const m = await acquireBarrier(env, { kind: "migration", owner: "run-a", ttlMs: TTL, now: NOW });
    env.LEDGER._db.exec("CREATE TRIGGER boom BEFORE UPDATE OF status ON backups"
      + " BEGIN SELECT RAISE(ABORT, 'boom'); END");
    env.LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status, barrier_generation)"
      + " VALUES ('p', 1, 1, 'pending', ?)").run(m.generation);
    const r = await takeoverBarrier(env, { owner: "op", ttlMs: TTL, now: NOW + TTL + 1, confirmedByOperator: true });
    assert.equal(r.ok, false, t("장벽-9: 묶음이 실패했는데 성공이라 했다"));
    assert.equal(r.code, "ledger_error", t("장벽-9: 장부 쓰기 실패의 답이 ledger_error 가 아니다"));
    const g = gate(env);
    assert.deepEqual([g.barrier_owner, g.barrier_generation], ["run-a", m.generation],
      t("장벽-9: ★ 버림이 실패했는데 주인 · 세대가 바뀌었다(옛 세대가 정상 백업인 채 남는다)"));
  }

  // ── 장벽-11. 진 넘겨받기는 사본을 버리지 않는다 — 넘겨받기가 읽은 뒤 옛 주인이 정상으로 풀면
  //    그 세대 사본은 **멀쩡한 백업**이다(풀기는 세대를 안 올린다). 버림은 새 주인이 이겼을 때만.
  {
    const env = makeEnv();
    const m = await acquireBarrier(env, { kind: "migration", owner: "run-a", ttlMs: TTL, now: NOW });
    env.LEDGER._db.prepare("INSERT INTO backups (backup_id, snapshot_at, created_at, status, barrier_generation,"
      + " main_db_hash, ledger_db_hash, object_key, object_bytes, object_hash, maintenance_epoch, key_fingerprint)"
      + " VALUES ('good', 1, 1, 'ready', ?, 'h', 'h', 'k', 1, 'h', 0, 'f')").run(m.generation);
    const realBatch = env.LEDGER.batch.bind(env.LEDGER);
    let fired = false;
    env.LEDGER.batch = async (stmts) => {
      if (!fired) { fired = true; await releaseBarrier(env, { owner: "run-a", generation: m.generation, now: NOW }); }
      return realBatch(stmts);
    };
    const r = await takeoverBarrier(env, { owner: "op", ttlMs: TTL, now: NOW + TTL + 1, confirmedByOperator: true });
    assert.ok(fired, t("장벽-11: 배리어가 안 걸렸다"));
    assert.equal(r.code, "takeover_lost", t("장벽-11: 옛 주인이 먼저 풀었는데 넘겨받기가 이겼다 " + JSON.stringify(r)));
    assert.equal(lrows(env, "SELECT status FROM backups WHERE backup_id = 'good'")[0].status, "ready",
      t("장벽-11: ★ 진 넘겨받기가 멀쩡한 백업을 버렸다"));
  }

  // ── 장벽-12. 점검 전환이 중간에 실패해도 「자물쇠는 걸렸는데 열림」이 남지 않는다(검토 1 · 차단).
  {
    const env = makeEnv();
    const realPrepare = env.LEDGER.prepare.bind(env.LEDGER);
    let broke = false;
    env.LEDGER.prepare = (sql) => {
      if (!broke && /INSERT INTO transitions/.test(sql)) { broke = true; throw new Error("ledger down"); }
      return realPrepare(sql);
    };
    const r = await acquireBarrier(env, { kind: "backup", owner: "run-a", ttlMs: TTL, now: NOW });
    env.LEDGER.prepare = realPrepare;
    assert.ok(broke, t("장벽-12: 배리어가 안 걸렸다"));
    assert.equal(r.ok, false, t("장벽-12: 전환이 실패했는데 성공이라 했다"));
    const g = gate(env);
    assert.equal(g.barrier_kind, null, t("장벽-12: ★ 전환이 실패했는데 자물쇠가 걸려 있다"));
    assert.equal(await acquireLease(env, LEASE_MODES_REQUEST), null,
      t("장벽-12: ★ 실패 뒤 손님 임차증이 나간다 — 닫힌 쪽으로 남지 않았다"));
  }

  // ── 장벽-13. 둘 다 점검 전환을 지난 뒤 자물쇠 문장에 닿아도 하나만 이긴다 — 막는 것은 자물쇠
  //    문장의 「자물쇠 없음」 조건이다(전환 쪽 가드가 못 잡는 순서). B 가 A 의 전환 **전에** 열림을
  //    읽었다는 것을 낡은 읽기 한 번으로 재현하고, A 의 자물쇠 문장 직전에 B 를 끝까지 돌린다.
  {
    const env = makeEnv();
    const realPrepare = env.LEDGER.prepare.bind(env.LEDGER);
    let staleOnce = false, fired = false, rB = null;
    env.LEDGER.prepare = (sql) => {
      if (staleOnce && /^SELECT mode, epoch, drained_at, pending_transition FROM maintenance/.test(sql)) {
        staleOnce = false;
        return { first: async () => ({ mode: "open", epoch: 0, drained_at: null, pending_transition: null }) };
      }
      const st = realPrepare(sql);
      if (!fired && /SET barrier_kind = \?/.test(sql)) {
        fired = true;
        const bind = st.bind.bind(st);
        st.bind = (...a) => { const b = bind(...a); const run = b.run.bind(b);
          b.run = async () => { staleOnce = true;
            rB = await acquireBarrier(env, { kind: "migration", owner: "run-b", ttlMs: TTL, now: NOW });
            return run(); };
          return b; };
      }
      return st;
    };
    const rA = await acquireBarrier(env, { kind: "backup", owner: "run-a", ttlMs: TTL, now: NOW });
    env.LEDGER.prepare = realPrepare;
    assert.ok(fired && rB, t("장벽-13: 배리어가 안 걸렸다"));
    assert.equal(rB.ok, true, t("장벽-13: 준비 — B 가 자물쇠를 못 잡았다 " + JSON.stringify(rB)));
    assert.deepEqual([rA.ok, rA.code], [false, "barrier_lost"],
      t("장벽-13: ★ 이미 걸린 자물쇠 위에 A 가 또 잡았다 " + JSON.stringify(rA)));
    assert.equal(gate(env).barrier_owner, "run-b", t("장벽-13: 자물쇠 주인이 바뀌었다"));
  }

  // ── 장벽-10. 만료가 지난 자물쇠는 경보다(자동 넘겨받기 없음) · 못 읽으면 경보다.
  {
    const env = makeEnv();
    assert.equal(await barrierAlert(env, NOW), false, t("장벽-10: 자물쇠가 없는데 경보다"));
    await acquireBarrier(env, { kind: "backup", owner: "run-a", ttlMs: TTL, now: NOW });
    assert.equal(await barrierAlert(env, NOW + TTL - 1), false, t("장벽-10: 만료 전인데 경보다"));
    assert.equal(await barrierAlert(env, NOW + TTL + 1), true, t("장벽-10: 만료가 지났는데 경보가 없다"));
    assert.equal(gate(env).barrier_owner, "run-a", t("장벽-10: 경보가 자물쇠를 넘겨받았다"));
    const broken = { LEDGER: { prepare: () => { throw new Error("down"); } } };
    assert.equal(await barrierAlert(broken, NOW), true, t("장벽-10: 장부를 못 읽었는데 경보가 아니다"));
  }

  // ── 장벽-14. **자물쇠 없이** 셔터가 오래 내려가 있거나 전환이 중간에 멈춰 있으면 경보다(회의 46).
  {
    const OLD = NOW + SHUTTER_ALERT_MS + 1, EDGE = NOW + SHUTTER_ALERT_MS;
    const set = (env, sql) => env.LEDGER._db.exec("UPDATE maintenance SET " + sql);
    for (const mode of ["maintenance", "restore_closed"]) {
      const env = makeEnv();
      await setMode(env, mode, { now: NOW });
      assert.equal(await barrierAlert(env, EDGE), false, t(`장벽-14: ${mode} — 방금 내렸는데 경보다`));
      assert.equal(await barrierAlert(env, OLD), true, t(`장벽-14: ★ ${mode} — 셔터가 오래 내려가 있는데 경보가 없다`));
      set(env, "closed_at = NULL");
      assert.equal(await barrierAlert(env, NOW), true, t(`장벽-14: ${mode} — 언제 내렸는지 모르는데 괜찮다고 한다`));
    }
    const env = makeEnv();
    assert.equal(await barrierAlert(env, OLD), false, t("장벽-14: 열려 있는데 경보다"));
    set(env, "pending_transition = 'tr-1'");
    assert.equal(await barrierAlert(env, NOW), true, t("장벽-14: ★ 기록 없이 멈춘 전환인데 경보가 없다"));
    env.LEDGER._db.exec(`INSERT INTO transitions (transition_id, source_epoch, target_epoch, target_mode, state, started_at, updated_at)
                         VALUES ('tr-1', 1, 2, 'maintenance', 'started', ${NOW}, ${NOW})`);
    assert.equal(await barrierAlert(env, EDGE), false, t("장벽-14: 방금 시작한 전환인데 경보다"));
    assert.equal(await barrierAlert(env, OLD), true, t("장벽-14: ★ 오래 멈춘 전환인데 경보가 없다"));
    // 도는 공사 — 자물쇠가 있으면 만료가 정한다(셔터를 내린 지 오래됐어도 아직 만료 전이면 정상이다).
    const busy = makeEnv();
    await acquireBarrier(busy, { kind: "migration", owner: "run-a", ttlMs: 10 * SHUTTER_ALERT_MS, now: NOW });
    assert.equal(await barrierAlert(busy, OLD), false, t("장벽-14: 만료 전인 공사 중인데 경보다"));
  }
}

console.log(`test-deletion-ledger: ${n}개 통과 — 표식 HMAC · saga 실패 매트릭스 · lease/epoch fencing · `
  + `promote-only reconciliation · stale pending 5조건 · ledger 병합(방향·충돌·검증) · `
  + `재삭제 대상 고유 UID · 복원 금지 gate 9조건(질의로만 참이 되는 noActiveLeases 포함) · confirmed 만 정리 · `
  + `T78 pending 도 fencing · 확정은 일회성(보유기간이 안 밀린다) · `
  + `T82 drain 증거가 mode·epoch·신규 lease 와 결속 · `
  + `T87 lease context(ledger 발급 epoch · 문자열·위조 거부 · epoch 인자 0개) · `
  + `장벽 1~14(잡기 · 풀기 · 넘겨받기 한 묶음 · 옆문 · 만료 경보)`);
