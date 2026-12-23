// 별명 창구와 금칙어([R-NICK-1] · 설계서 §4-14 · `PWA3-15a` · `PWA3-31` · `PWA3-33` · `PWA3-33a`).
// `node scripts/test-nickname.mjs`
//
// 비유: 이름표 창구가 하나뿐인지, 금지 낱말 표가 정한 그 표인지, 걸렸을 때 한 줄만 말하는지 잰다.
// ⛔ 못 재는 것: 목록이 충분한지. 목록은 언제나 늦다 — 그래서 신고 경로가 있는지를 함께 잰다.
import "./_workers-shim.mjs";
import "./_build-contract.mjs";
import assert from "node:assert";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import worker, { createAccountWithPolicy, newSession, routeFor } from "../worker/index.js";
import { NICKNAME_MAX, normNickname, nicknameBlocked } from "../worker/nickname.js";
import { NICKNAME_WORDS } from "../worker/nickname-words.js";
import { render, TARGET } from "./build-nickname-words.mjs";
import { makeD1, makeLedger, asRequest } from "./_d1.mjs";

let n = 0;
const t = (m) => { n++; return m; };
const R = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const ORIGIN = "https://app.test", SAY = "그 별명은 쓸 수 없어요. 다른 별명을 골라 주세요";
const makeEnv = () => ({ APP_ORIGIN: ORIGIN, STATE_KEY: "k", RL_KEY: "k", DEV_RATE_LIMIT: "1", TOMBSTONE_KEY: "k", DELETION_KEY: "k",
  SESSION_ENVELOPE_KEY: "k", SIGNUP_STATE_KEY: Buffer.alloc(32, 7).toString("base64url"), DB: makeD1(), LEDGER: makeLedger() });
let seq = 0;
async function mkUser(env) {
  const uid = await asRequest(env, (fe) => createAccountWithPolicy(fe, "kakao", "s" + ++seq, { stateHash: "h" + seq, stateExp: Date.now() + 6e5, occurredAt: Date.now() }));
  return { uid, token: await asRequest(env, (fe) => newSession(fe, uid)) };
}
const call = async (env, token, method, path, body, headers = { Origin: ORIGIN }) => {
  const r = await worker.fetch(new Request("https://api.test/api" + path, { method, headers: { "Content-Type": "application/json", Cookie: "shh_s=" + token, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { s: r.status, b: await r.json().catch(() => null) };
};
const row = (env, uid) => ({ ...env.DB._db.prepare("SELECT words, nickname, version, updated_at FROM books WHERE user_id = ?").get(uid) });
const BAD = NICKNAME_WORDS.find((w) => /^[가-힣]{2}$/.test(w));

// ══ 1. 목록 — 정한 그 목록이고, 이용 조건이 옆에 통째로 있다 ══════════════════
{
  // git 이 그 저장소의 커밋 96d6ce48 에 적은 값 그대로다. 글자 하나라도 바뀌면 다르다.
  const blob = (p) => { const b = readFileSync(new URL("../" + p, import.meta.url)); return createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex"); };
  assert.equal(blob("data/korean-bad-words/korean-bad-words.md"), "5e23768b7ce9e226117f9a84f868c61a72f24123", t("금칙어 원본이 정한 목록이 아니다"));
  assert.equal(blob("data/korean-bad-words/LICENSE"), "be9de74b426cc4345925ca7e86b798366036e9bf", t("이용 조건 파일이 원본과 다르다"));
  assert.equal(readFileSync(TARGET, "utf8"), render(normNickname), t("worker/nickname-words.js 가 원본에서 만든 것과 다르다 — scripts/build-nickname-words.mjs 를 다시 돌린다"));
  assert.ok(NICKNAME_WORDS.length > 3000, t(`목록이 ${NICKNAME_WORDS.length}개뿐이다 — 큰 목록이 아니다`));
}

// ══ 2. 판정 ═══════════════════════════════════════════════════════════════
{
  const spaced = [...BAD].join(" . ");
  for (const s of [BAD, spaced, "나는" + BAD + "야", "ＳＥＸＹ", "s-e-x-y", "SeXy"]) assert.ok(nicknameBlocked(s), t(`「${s.length}자」 별명이 안 걸렸다`));
  // 짧은 낱말은 별명 전체일 때만.
  for (const [w, inside] of [["버", "버들"], ["ca", "carol"]]) {
    assert.ok(NICKNAME_WORDS.includes(w) && nicknameBlocked(w), t(`짧은 낱말 「${w}」 이 별명 전체인데 안 걸렸다`));
    assert.ok(!nicknameBlocked(inside), t(`「${inside}」 이 짧은 낱말 때문에 막혔다`));
  }
  assert.ok(NICKNAME_WORDS.includes("농아") && NICKNAME_WORDS.includes("레즈") && nicknameBlocked("레즈"), t("예외가 가리키는 낱말이 표에 없다 — 예외가 헛돈다"));
  for (const ok of ["농아", "농아인", "레즈비언", "나는 레즈비언"]) assert.ok(!nicknameBlocked(ok), t(`스스로를 부르는 말 「${ok}」 이 막혔다`));
  assert.ok(nicknameBlocked("농아" + BAD) && nicknameBlocked(BAD + "레즈비언"), t("예외 낱말을 붙이면 금칙어가 지나간다"));
  // 예외 낱말에 반쯤 걸쳐 만들어지는 금칙어 — 표 전체에서 걸치는 꼴을 만들어 하나도 안 지나가는지 본다.
  let over = 0;
  for (const a of ["농아", "레즈비언"]) for (const w of NICKNAME_WORDS) for (let k = 1; k < Math.min(a.length, w.length); k++) {
    for (const s of [w.endsWith(a.slice(0, k)) && w + a.slice(k), w.startsWith(a.slice(-k)) && a + w.slice(k)]) if (s) {
      over++; assert.ok(nicknameBlocked(s), t("예외 낱말에 걸친 금칙어가 지나간다"));
    }
  }
  assert.ok(over > 10, t(`걸치는 꼴을 ${over}개만 만들었다 — 위 검사가 헛돈다`));
  for (const ok of ["", "콩이", "토끼", "지은", "민준", "우리자기", "Jessica", "😀", "보고싶어"]) assert.ok(!nicknameBlocked(ok), t(`멀쩡한 별명 「${ok}」 이 막혔다`));
}

// ══ 3. 창구 ═══════════════════════════════════════════════════════════════
{
  const env = makeEnv(), a = await mkUser(env);
  assert.deepEqual(await call(env, a.token, "PUT", "/me/nickname", { name: "  콩이  " }), { s: 200, b: { ok: true, name: "콩이" } }, t("별명이 저장되지 않는다"));
  assert.deepEqual(row(env, a.uid), { words: "[]", nickname: "콩이", version: 0, updated_at: 0 }, t("단어장이 없는 사람의 별명 행이 다르다"));
  // 별명만 있는 사람의 첫 단어 저장 — 부딪히지 않고, 별명은 그대로다.
  const put = await call(env, a.token, "PUT", "/book", { words: ["사랑"], version: 0, me: a.uid });
  assert.deepEqual([put.s, put.b.version, "name" in put.b, row(env, a.uid).nickname], [200, 1, false, "콩이"], t("별명을 먼저 지은 사람의 첫 저장이 다르다"));
  // 별명을 바꿔도 단어 · 판 번호 · 시각은 그대로다.
  const before = row(env, a.uid);
  await call(env, a.token, "PUT", "/me/nickname", { name: "토끼", me: a.uid });
  assert.deepEqual(row(env, a.uid), { ...before, nickname: "토끼" }, t("별명을 바꾸며 단어장을 건드렸다"));
  assert.equal((await call(env, a.token, "GET", "/book")).b.name, "토끼", t("새 별명이 안 보인다"));

  // 걸리면 저장 없이 그 한 줄만 — 어느 낱말인지 말하지 않는다. 계정도 단어장도 그대로다.
  const kept = row(env, a.uid);
  for (const bad of [BAD, "나는" + BAD, "버"])
    assert.deepEqual(await call(env, a.token, "PUT", "/me/nickname", { name: bad }), { s: 400, b: { error: SAY, code: "nickname_rejected" } }, t("걸린 별명의 답이 한 줄이 아니다"));
  assert.deepEqual(row(env, a.uid), kept, t("걸린 별명이 무엇인가를 바꿨다"));
  // 자른 뒤를 본다 — 스무 자 밖의 글자로 판정하지도, 저장하지도 않는다.
  const long = "가나다".repeat(9);
  assert.equal((await call(env, a.token, "PUT", "/me/nickname", { name: long })).b.name, long.slice(0, NICKNAME_MAX), t("긴 별명을 자르지 않았다"));
  assert.equal((await call(env, a.token, "PUT", "/me/nickname", { name: "" })).b.name, "", t("별명을 못 지운다"));
  for (const bad of [{}, { name: 1 }, { name: null }, [], null]) assert.equal((await call(env, a.token, "PUT", "/me/nickname", bad)).s, 400, t(`모양이 틀린 요청(${JSON.stringify(bad)})이 통했다`));
  assert.equal(row(env, a.uid).nickname, "", t("모양이 틀린 요청이 별명을 바꿨다"));

  // 문지기 — 세션 · 출처 · 다른 계정.
  const b = await mkUser(env);
  assert.equal((await call(env, "x", "PUT", "/me/nickname", { name: "콩이" })).s, 401, t("세션 없이 별명을 바꿨다"));
  assert.equal((await call(env, a.token, "PUT", "/me/nickname", { name: "콩이" }, {})).s, 403, t("출처 없이 별명을 바꿨다"));
  assert.deepEqual([(await call(env, b.token, "PUT", "/me/nickname", { name: "콩이", me: a.uid })).b.accountChanged, env.DB._db.prepare("SELECT COUNT(*) n FROM books WHERE user_id = ?").get(b.uid).n],
    [true, 0], t("다른 계정이라 믿고 보낸 별명이 저장됐다"));
  const r = routeFor("PUT", "/me/nickname");
  assert.ok(r && r.auth && r.bucket === "write" && r.compat === "header", t("별명 문의 세 칸(세션 · 횟수 · 계약)이 다르다"));
}

// ══ 3-1. 겹쳐 온 저장 · 멈춘 동안 ════════════════════════════════════════════
for (const order of [["book", "nick"], ["nick", "book"]]) for (const fresh of [true, false]) {
  const env = makeEnv(), a = await mkUser(env);
  if (!fresh) await call(env, a.token, "PUT", "/book", { words: ["옛말"], version: 0 });
  const send = { book: () => call(env, a.token, "PUT", "/book", { words: ["사랑"], version: fresh ? 0 : 1 }), nick: () => call(env, a.token, "PUT", "/me/nickname", { name: "콩이" }) };
  assert.deepEqual((await Promise.all(order.map((k) => send[k]()))).map((r) => r.s), [200, 200], t(`겹친 저장이 막혔다(${order} · 처음 ${fresh})`));
  const r = row(env, a.uid);
  assert.deepEqual([r.words, r.nickname, r.version], ['["사랑"]', "콩이", fresh ? 1 : 2], t(`겹친 저장이 한쪽을 잃었다(${order} · 처음 ${fresh})`));
}
{
  // 요청이 통로를 지난 뒤 저장을 멈추면(세대가 오르면) 그 요청의 별명은 안 적힌다.
  const env = makeEnv(), a = await mkUser(env);
  await call(env, a.token, "PUT", "/me/nickname", { name: "콩이" });
  const real = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql) => { if (/INSERT INTO books/.test(sql)) env.DB._db.exec("UPDATE write_fence SET epoch = epoch + 1"); return real(sql); };
  const r = await call(env, a.token, "PUT", "/me/nickname", { name: "토끼" });
  env.DB.prepare = real;
  assert.ok(r.s !== 200 && row(env, a.uid).nickname === "콩이", t(`저장을 멈춘 뒤에 별명이 적혔거나 성공이라 답했다(${r.s})`));
}

// ══ 4. 별명이 바뀌는 문은 하나다 ═════════════════════════════════════════════
{
  const env = makeEnv(), a = await mkUser(env);
  for (const name of ["콩이", "", null]) {
    assert.deepEqual((await call(env, a.token, "PUT", "/book", { words: ["사랑"], name, version: 0 })).b?.code, "bad_format", t("단어장 저장이 별명 칸을 받았다"));
    assert.equal(env.DB._db.prepare("SELECT COUNT(*) n FROM books").get().n, 0, t("별명 칸을 거절하면서 단어를 저장했다"));
  }
  const code = R("worker/index.js") + R("worker/leave.js") + R("worker/cleanup/index.js");
  const writes = [...code.matchAll(/`([^`]*)`/g)].map((m) => m[1]).filter((q) => /^\s*(INSERT INTO|UPDATE) books/.test(q) && /nickname/.test(q));
  assert.equal(writes.length, 1, t(`별명 칸을 쓰는 문장이 ${writes.length}개다 — 창구가 하나가 아니다`));
  // 같은 판의 화면도 옛 문에 별명을 싣지 않는다(두 문을 한 회차에 낸다).
  const api = R("js/authApi.js"), putBook = api.slice(api.indexOf("const apiPutBook"), api.indexOf("const apiPutNickname"));
  assert.ok(putBook.includes("words") && !/\bname\b/.test(putBook), t("화면이 단어장 저장에 별명을 싣는다"));
}

// ══ 5. 신고 경로 — 별명이 보이는 화면에 있고, 받은 뒤의 절차가 있다 ═════════════════
{
  assert.match(R("js/friends.js"), /불쾌한 별명은 <a href="mailto:privacy@withshhh\.com">/, t("친구 화면에 신고 경로가 없다"));
  const run = R("docs/OPS_RUNBOOK.md");
  assert.ok(run.includes("별명 신고를 받았을 때") && /SELECT epoch FROM maintenance WHERE id = 1 AND mode = 'open' AND pending_transition IS NULL/.test(run) && /UPDATE books SET nickname = ''[^\n]*hex\(nickname\)[^\n]*write_fence/.test(run), t("신고를 받은 뒤의 절차가 없다"));
  assert.ok(existsSync(new URL("../data/korean-bad-words/LICENSE", import.meta.url)));
}
console.log(`test-nickname: ${n}개 통과 — 목록 원본과 이용 조건 · 판정(기호 · 전각 · 짧은 낱말) · 창구 하나 · 걸리면 한 줄 · 신고 경로`);
