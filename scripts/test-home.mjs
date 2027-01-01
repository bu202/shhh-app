// 홈의 '오늘의 수어' 검증. `node scripts/test-home.mjs`
// app.js 의 진짜 dailyIndex/todaysWord 를 쓴다(로직 중복 없음).
import { readFileSync } from "node:fs";
import assert from "node:assert";
import { loadApp } from "./_app.mjs";

const M = loadApp("dailyIndex, todaysWord, dailyPool, loadDaily");
const dict = JSON.parse(readFileSync(new URL("../data/ksl-dict.json", import.meta.url), "utf8"));
// 후보 목록을 실제로 읽는다. 안 읽으면 앱과 다른 풀(사전 전체)을 재게 돼 이 테스트가 거짓말을 한다.
await M.loadDaily();

// 1. 같은 날이면 항상 같은 단어. 이게 깨지면 "둘이 같은 단어를 본다"는 전제가 무너진다.
const a = M.todaysWord(dict, "2026-08-05");
const b = M.todaysWord(dict, "2026-08-05");
assert.equal(a.word, b.word, "같은 날짜인데 단어가 다름");

// 2. 그림이 있어야 한다 — 홈은 손모양을 보여주는 화면이다.
assert.ok(a.media.src.length, `'${a.word}' 에 그림이 없음`);

// 3. 후보는 전부 그림 있는 순한글 짧은 표제어(변이형 ①②·기호 제외).
const pool = M.dailyPool(dict);
assert.ok(pool.length > 500, `후보가 너무 적음(${pool.length})`);
for (const e of pool) {
  assert.match(e.word, /^[가-힣]{1,4}$/, `후보에 이상한 표제어: ${e.word}`);
  assert.ok(e.media.src.length, `후보에 그림 없는 것: ${e.word}`);
}

// 3b. 첫 화면에 내놓을 말이 아닌 것은 후보에 없다.
// 군 계급·행정 용어가 '오늘의 수어'로 떴던 자리다(2026-08-08). 조건이 "그림 있고 4글자 이하"뿐이라
// 사전 전체가 후보였다. 분류가 '일상생활 > 기타'인 것을 빼서 고쳤다 — 이 필터를 되돌리면 여기서 걸린다.
const words = new Set(pool.map((e) => e.word));
for (const w of ["소령", "대령", "중령", "대위", "소위", "준장"]) {
  assert.ok(!words.has(w), `'${w}' 가 아직 오늘의 수어 후보에 있다 — 분류 필터가 안 걸렸다`);
}
// 3c. 분류가 못 거른 무거운 말(2026-08-12). 홈에 '죄수'가 떴다 — 분류는 주제만 적어 둔 것이라
// '일상생활 > 인간' 안에 죄수·감옥이 같이 있다. app.js 의 HEAVY 목록을 지우면 여기서 걸린다.
for (const w of ["죄수", "감옥", "교도소", "사형", "폭행", "백혈병", "치매", "죽다"]) {
  assert.ok(!words.has(w), `'${w}' 가 아직 오늘의 수어 후보에 있다 — HEAVY 목록이 안 걸렸다`);
}
// 지우기만 한 게 아니라는 확인. 일상어가 같이 날아갔으면 필터가 과하다.
// 가벼운 병과 중립적인 직업어까지 빼면 과한 것이다 — 둘이 실제로 주고받는 말이다.
for (const w of ["사랑", "호랑이", "커피", "연애", "감기", "두통", "병원", "경찰", "장애인"]) {
  assert.ok(words.has(w), `'${w}' 가 후보에서 빠졌다 — 필터가 과하다`);
}

// 4. 날이 바뀌면 골고루 돈다. 한 단어에 눌러앉으면(해시가 망가지면) 여기서 걸린다.
const year = [...Array(365)].map((_, i) =>
  M.todaysWord(dict, new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10)).word);
const uniq = new Set(year).size;
// 3,308개 후보에서 365번 뽑으면 겹침을 감안해 ~345개가 정상. 288개면 해시가 뭉친 것.
assert.ok(uniq > 330, `365일에 서로 다른 단어가 ${uniq}개뿐 — 해시가 뭉쳤다`);

// 5. 범위 밖으로 나가지 않는다.
for (const n of [1, 2, 7, 3622]) {
  const i = M.dailyIndex("2026-08-05", n);
  assert.ok(i >= 0 && i < n, `dailyIndex 범위 벗어남: ${i} (len=${n})`);
}

// 6. 글자색은 어느 바탕 위에서도 읽힌다(대비 4.5 이상). 색을 바꾸다 흐려지면 여기서 걸린다.
//    전에는 단추의 흰 글씨가 2.80, 흐린 글씨가 2.81 이었다(2026-12-31).
const css = readFileSync(new URL("../css/style.css", import.meta.url), "utf8");
const token = (n) => css.match(new RegExp(`--${n}: (#[0-9A-Fa-f]{3,6});`))[1].replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3");
const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
for (const [text, backs] of Object.entries({
  ink: ["cream", "paper", "peach", "line"], sub: ["cream", "paper", "peach", "line", "mint-s"],
  muted: ["cream", "paper", "peach", "line"], "coral-d": ["cream", "paper", "peach"], "mint-d": ["mint-s", "paper"],
  paper: ["coral-d", "coral-p", "ink"],
})) for (const back of backs) {
  const c = contrast(token(text), token(back));
  assert.ok(c >= 4.5, `--${text} 글자가 --${back} 위에서 흐리다(대비 ${c.toFixed(2)})`);
}
// 7. 12px 보다 작은 글자는 없다. 상대 크기로 줄이는 것도 막는다 — 14px 의 .82em 이 11.48px 였다.
assert.deepEqual(css.match(/font-size: 0?\.\d+r?em/g), null, "둘레 글자보다 작게 줄이는 상대 크기가 있다");
assert.deepEqual(css.match(/font-size: (?:\d|1[01])(?:\.\d+)?px/g), null, "12px 보다 작은 글자가 있다");

// 8. 뒤로 가기 · 연습 이어 하기. 화면을 흉내만 낸다 — 진짜 브라우저의 발자국 규칙만 지킨다.
{
  const els = {}, on = {}, trail = [{ state: null }];
  let at = 0, shut = null;
  const el = (id) => (els[id] ??= { id, childElementCount: 0, dataset: {}, classList: { toggle() {} }, firstChild: {}, style: {},
    setAttribute() {}, removeAttribute() {}, toggleAttribute() {}, appendChild() {}, append() {}, blur() {}, addEventListener(k, f) { this[k] = f; } });
  globalThis.document = { getElementById: el, createElement: () => el("new" + Math.random()), querySelectorAll: () => [],
    querySelector: (q) => (q.includes("data-dismiss") ? shut : el(q)) };
  globalThis.addEventListener = (k, f) => { on[k] = f; };
  globalThis.setInterval = () => 0;                   // 움직이는 그림의 시계. 켜 두면 시험이 안 끝난다
  const step = (n) => { at += n; on.popstate({ state: trail[at].state }); };
  globalThis.history = { get state() { return trail[at].state; }, back: () => step(-1),
    replaceState: (state) => { trail[at].state = state; },
    pushState: (state) => { trail.length = ++at; trail.push({ state }); } };
  const words = ["감사합니다", "먹다", "학교", "커피"];
  const N = loadApp("setupTabs, loadDictionary, buildIndex, startQuiz, quizGoing, getQuiz: () => quiz, dropWord: () => BOOK.pop()",
    { "shh-wordbook": JSON.stringify(words) });
  N.buildIndex(await N.loadDictionary());
  const go = N.setupTabs(), title = () => el("screen-title").firstChild.textContent;
  go("home"); assert.equal(at, 0, "첫 화면이 발자국을 남겼다 — 뒤로 눌러도 앱을 못 나간다");
  go("dict"); go("book"); go("book"); assert.equal(at, 2, "같은 화면을 다시 눌렀는데 발자국이 늘었다");
  step(-1); assert.equal(title(), "사전", "뒤로 가기가 바로 전 화면으로 안 갔다");
  step(-1); assert.equal(title(), "shhh!", "뒤로 가기가 홈으로 안 갔다"); assert.equal(at, 0);
  go("me"); go("settings"); el("back").click(); assert.equal(title(), "마이"); assert.equal(at, 1, "‹ 가 발자국을 하나 더 남겼다");
  go("settings"); go("account"); go("me"); step(-1); assert.equal(title(), "마이", "로그아웃한 뒤 빈 계정 화면으로 갔다");
  go("quiz"); const round = N.getQuiz(); assert.ok(round, "연습이 안 열렸다");
  let closed = 0; shut = { click() { closed++; shut = null; } };
  const was = at; step(-1); assert.equal(closed, 1); assert.equal(title(), "연습", "창만 닫아야 하는데 화면까지 옮겼다"); assert.equal(at, was);
  go("dict"); go("quiz"); assert.equal(N.getQuiz(), round, "다녀왔더니 풀던 문제가 처음부터 다시 시작됐다");
  // 앱을 연 채 누른 링크 — 자리는 하나만 늘고, 뒤로 누르면 누르기 전 화면이다.
  go("book"); trail.length = ++at; trail.push({ state: null }); on.popstate({ state: null }); assert.equal(title(), "우리 단어장");
  const link = at; go("dict"); assert.equal(at, link, "링크 하나에 발자국이 둘 남았다"); step(-1); assert.equal(title(), "우리 단어장");
  // 주소를 고칠 때 발자국에 적은 화면 이름을 지우면, 돌아왔을 때 그 화면이 아니라 홈으로 간다.
  for (const f of ["app", "auth", "friends"])
    assert.ok(!/replaceState\(null/.test(readFileSync(new URL(`../js/${f}.js`, import.meta.url), "utf8")), `${f}.js 가 발자국의 화면 이름을 지운다`);
  N.dropWord(); go("dict"); go("quiz"); assert.notEqual(N.getQuiz(), round, "단어장이 바뀌었는데 옛 문제를 이어 갔다");
}

// 8-2. 담기 줄은 담길 이름을 말하고, 로그인 전이면 누르기 전에 말한다. 안내문의 예는 시제 줄과 어긋나지 않는다.
{
  const src = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const line = src.slice(src.indexOf("  label.textContent = !authToken()"), src.indexOf("  btn.textContent = full ?"));
  const say = (signedIn, full, fresh) => { const label = {};
    new Function("label", "authToken", "full", "fresh", "bookItem", "bare", line)(label, () => signedIn, full, fresh, (w) => ({ label: w }), (w) => w);
    return label.textContent; };
  assert.equal(say(null, false, ["보고 싶다"]), "단어를 담으려면 로그인이 필요해요");
  assert.equal(say("kakao", false, ["보고 싶다"]), "담을 단어: 보고 싶다");
  assert.equal(say("kakao", true, ["보고 싶다"]), "", "벽에 닿았을 때는 단추가 대신 말한다");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(!/었어[^<]*전부 같은 수어/.test(html), "안내문이 과거형까지 같은 수어라고 말한다 — 시제는 「마침」을 붙인다고 적었다");
}

// 9. 처음 온 사람의 화면은 저절로 다시 열지 않는다. 쓰던 사람에게 새 판이 오면 꼭 한 번 다시 연다.
{
  const src = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const block = src.slice(src.indexOf('if ("serviceWorker" in navigator) {'), src.lastIndexOf("\nmain();"));
  const run = (controller, href = "https://x/", stale = false) => {
    let change, reloads = 0;
    new Function("navigator", "window", "location", "buildStale", block)(
      { serviceWorker: { controller, register: async () => {}, addEventListener: (k, f) => { if (k === "controllerchange") change = f; } } },
      { addEventListener() {} }, { href, reload: () => reloads++ }, () => stale);
    return () => { change(); return reloads; };
  };
  const newcomer = run(null);
  assert.equal(newcomer(), 0, "처음 온 사람의 화면이 저절로 다시 열렸다");
  assert.equal(newcomer(), 1, "열어 둔 사이 새 판이 왔는데 다시 열지 않았다"); assert.equal(newcomer(), 1, "다시 열기가 되풀이된다");
  assert.equal(run(null, undefined, true)(), 1, "낡은 파일로 열린 화면이 그대로 남았다");
  assert.equal(run({})(), 1, "쓰던 사람이 새 판으로 안 넘어갔다"); assert.equal(run({}, "https://x/?code=1")(), 0, "로그인 왕복 중에 다시 열었다");
}

console.log(`ok — 오늘의 수어 '${a.word}' · 후보 ${pool.length}개 · 365일 중 서로 다른 단어 ${uniq}개`);
