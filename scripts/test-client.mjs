// 클라이언트의 **실패 처리**를 잰다. 이 저장소에 없던 종류의 테스트다.
//
// 왜 필요한가: test-auth 는 순수 함수(syncPlan)와 소스 문자열만 보고, test-friends 는 서버만 본다.
// 그 사이에 낀 것 — 버튼을 눌렀는데 서버가 500 을 냈을 때 화면이 무슨 말을 하는가 — 을
// 재는 검사가 **하나도 없었다.** 그래서 "계정을 지웠어요"라고 말하면서 아무것도 안 지우는
// 코드가 96개 통과 상태로 살아 있었다.
//
// 방법: 정규식으로 소스를 훑지 않는다(그건 "코드가 이렇게 생겼나"이지 "이렇게 도나"가 아니다).
// index.html 과 **같은 순서로** 세 파일을 이어 붙여 실제로 실행하고, 진짜 클릭 처리기를 부른다.
// app.js 는 안 싣는다 — 여기서 재는 것은 로그인·저장·친구뿐이라 app.js 가 주는 이름은 스텁으로 둔다.
import { readFileSync } from "node:fs";
import assert from "node:assert";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
// 화면이 말하는 자기 세대. **저장소의 `js/build.js` 에서 읽는다** — 여기 손으로 적으면
// 그 파일이 바뀔 때 이 스위트만 조용히 옛 값을 쓰게 된다(빌드는 dist 쪽만 다시 박는다).
const CLIENT_BUILD = (read("js/build.js").match(/window\.SHH_BUILD = "([^"]*)"/) || [])[1];
if (!CLIENT_BUILD) throw new Error("js/build.js 에서 세대 값을 못 읽었다 — 세대 대조 검사가 헛돈다");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 마이크로태스크가 다 돌 때까지. sync() 처럼 await 되지 않는 호출이 있어서 필요하다.
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

// ── 브라우저 스텁 ──────────────────────────────────────────────────────
// 진짜 DOM 이 아니라 **이 코드가 실제로 쓰는 것만** 흉내 낸다(jsdom 을 넣지 않는 이유).
function makeEl(tag = "div") {
  return {
    tagName: tag, className: "", type: "", id: "", hidden: false, value: "", maxLength: 0,
    // 가입 화면이 쓰는 것들. 없으면 "함수가 아니다"로 죽는데, 그건 화면이 아니라
    // **스텁이 모자란 것**이라 진짜 결함을 가린다.
    href: "", target: "", rel: "", checked: false, disabled: false, parentNode: null,
    dataset: {}, children: [], handlers: {}, attrs: {}, _text: "", _html: "",
    classList: { toggle() {}, add() {}, remove() {} },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v); this.children = []; },
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v); this.children = []; },
    get firstChild() { return this.children[0] || null; },
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    append(...cs) { for (const c of cs) { this.children.push(c); if (c) c.parentNode = this; } },
    insertBefore(c, ref) {
      const i = this.children.indexOf(ref);
      this.children.splice(i < 0 ? this.children.length : i, 0, c);
      c.parentNode = this;
      return c;
    },
    remove() {
      const p = this.parentNode;
      if (!p) return;
      const i = p.children.indexOf(this);
      if (i >= 0) p.children.splice(i, 1);
      this.parentNode = null;
    },
    addEventListener(n, fn) { (this.handlers[n] ||= []).push(fn); },
    setAttribute(k, v) { this.attrs[k] = v; },
    querySelectorAll() { return []; },
    click() { for (const fn of this.handlers.click || []) fn({ stopPropagation() {} }); },
    showModal() {}, close() {}, focus() {}, blur() {},
  };
}
const walk = (el, out = []) => { out.push(el); for (const c of el.children) walk(c, out); return out; };
const findText = (root, t) => walk(root).find((e) => e._text === t);
const allText = (root) => walk(root).map((e) => e._text + " " + e._html).join(" | ");

// store 를 **참조로** 받는다 — 같은 객체를 두 인스턴스에 주면 "한 기기의 탭 두 개"가 된다.
function loadClient({ store = {}, routes, loc = {} } = {}) {
  const calls = [];
  let route = routes || (() => ({ status: 200, body: {} }));
  let confirmAnswer = true;

  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  // loc 으로 로그인 왕복에서 돌아온 주소(`?code=…&state=…` · `#login=ok…`)를 만들 수 있다.
  // ⚠️ **`reload` 를 센다**(2026-08-26 · T93). 화면이 스스로 다시 읽으면 옛 캐시를 그대로
  //    다시 읽어 **무한 고리**가 된다 — 세지 않으면 그 고리를 아무도 못 잡는다.
  const reloads = { n: 0 };
  const location = { origin: "https://test", pathname: "/", search: "", hash: "", href: "",
                     reload: () => { reloads.n++; }, ...loc };
  // ⚠️ **replaceState 를 실제로 반영한다**(2026-08-25 · 위협 70). 예전에는 빈 함수라
  //    「주소를 지웠나」를 아무도 못 쟀다 — 그 눈멂 때문에 불완전한 OAuth 파라미터가
  //    주소에 영원히 남아 세션 폐기 재시도를 매 실행 억제하는 결함이 통과했다.
  const replaced = [];
  const history = {
    replaceState(_s, _t, url) {
      const u = new URL(String(url ?? ""), location.origin);
      location.pathname = u.pathname; location.search = u.search; location.hash = u.hash;
      replaced.push(String(url ?? ""));
    },
  };
  // ⚠️ `subtle` 은 **진짜**를 준다. 가입 화면이 정책 파일 바이트를 직접 해시해 서버 값과
  //    대조하는데, 그 해시를 흉내내면 재려던 것(해시가 다르면 가입 버튼을 안 그린다)을 못 잰다.
  const crypto = { randomUUID: () => "nonce-fixed", subtle: globalThis.crypto.subtle,
                   getRandomValues: (a) => globalThis.crypto.getRandomValues(a) };
  // 탭 저장소(조각 ③ · 짝 열쇠 원문). 탭마다 따로라 인스턴스마다 새로 만든다.
  const session = {};
  const sessionStorage = {
    getItem: (k) => (k in session ? session[k] : null),
    setItem: (k, v) => { session[k] = String(v); },
    removeItem: (k) => { delete session[k]; },
  };

  const fetch = async (url, opt = {}) => {
    const method = (opt.method || "GET").toUpperCase();
    const path = String(url).replace(/^\/api/, "");
    // 시간 제한이 **붙었는지**도 기록한다. 이 스텁은 진짜 타이머를 돌리지 않으므로
    // "12초 뒤에 끊기나"는 못 재지만, "끊을 수단을 들려 보냈나"는 여기서 잴 수 있다.
    // ⚠️ **헤더도 기록한다**(2026-08-27 · 위협 80). 「빌드 계약을 실었나」는 화면 코드의
    //    책임이고, 안 재면 한 자리만 빠져도 그 요청이 서버에서 426 을 받는다.
    calls.push({ method, path, aborts: !!opt.signal, body: opt.body,
                 headers: opt.headers || {} });
    const r = await route(method, path, opt);
    if (r.throw) throw new Error("offline");           // 네트워크 끊김
    // 시간 초과. **실제 타이머를 기다리지 않는다** — 12초를 세는 것은 브라우저 기능이고
    // 우리가 재려는 것은 "초과되면 화면이 뭐라고 하나"다. 그래서 결과만 흉내 낸다.
    // (12초라는 숫자 자체는 실제 느린 회선에서 사람이 확인해야 한다.)
    if (r.throwName) { const e = new Error("aborted"); e.name = r.throwName; throw e; }
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => { if (r.badJson) throw new Error("bad json"); return r.body ?? {}; },
      // 정책 문서는 **바이트로** 받는다 — 화면이 그것을 직접 해시하기 때문이다.
      arrayBuffer: async () => new TextEncoder().encode(r.text ?? "").buffer,
    };
  };

  const segs = ["mine", "friends"].map((b) => { const e = makeEl("button"); e.dataset.book = b; return e; });
  const byId = new Map();
  // 외부 스크립트는 `document.head` 에 붙는다. 붙은 것을 남겨 「무엇을 불러왔나」를 잰다.
  // (조각 ③) 옛 가입 화면의 사람 확인 위젯 대역은 그 화면과 함께 지웠다 — 가입 5 화면이 생기면 다시 세운다.
  const window = {};
  const head = makeEl("head");
  head.appendChild = (c) => { head.children.push(c); return c; };
  const document = {
    head,
    getElementById(id) {
      if (!byId.has(id)) { const e = makeEl(); e.id = id; byId.set(id, e); }
      return byId.get(id);
    },
    createElement: (t) => makeEl(t),
    querySelectorAll: (sel) => (sel.includes("seg") ? segs : []),
  };

  // app.js 가 주는 이름들. 여기서 재는 것과 무관한 것은 빈 함수로 둔다.
  const preamble = `
    let BOOK = [];
    const replaceBook = (w) => { BOOK = w.slice(); };
    const TOASTS = [];
    const toast = (m) => TOASTS.push(String(m));
    const GO = () => {};
    const HOOKS = { ready: [] };
    const onAppReady = (fn) => HOOKS.ready.push(fn);
    const onBookChanged = (fn) => { HOOKS.bookChanged = fn; };
    const onScreenShown = (fn) => { HOOKS.screenShown = fn; };
    const onInviteLink = (fn) => { HOOKS.inviteLink = fn; };
    const onMyPageSub = () => {};
    const onSaveGuard = () => {};
    const setEntitlement = () => false;
    const refreshStash = () => { HOOKS.stash = authToken() || "로그인 전"; };   // 담기 줄이 마지막으로 본 로그인 상태
    const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return ""; } };
    const bookItem = () => null, card = () => null, cardRow = () => null;
    const namedFingers = () => "", entryFrames = () => [], meaningOf = () => "";
    const bookCost = () => 0, requestPro = () => {};
    const FREE_LIMIT = 5, PRO_PRICE = "", BETA_NO_WALL = true;
    let isPro = false, isMaster = false;
  `;
  // ⚠️ **실제 페이지와 같은 순서로 읽는다.** index.html 이 `js/build.js` 를 auth.js 보다 먼저
  //    싣는다 — 여기서 빼면 `window.SHH_BUILD` 가 없어 화면이 세대 불일치로 판정하고,
  //    그러면 이 스위트 전체가 「계정 UI 가 닫힌 상태」를 재게 된다(실제로 그렇게 됐다).
  const src = preamble + read("js/build.js") + "\n"
    + read("js/authApi.js") + "\n" + read("js/auth.js") + "\n" + read("js/friends.js")
    + "\n; return { HOOKS, TOASTS, getBook: () => BOOK, setBook: (v) => { BOOK = v.slice(); } };";

  // window 이벤트를 붙잡아 둔다. `storage` 는 **다른 탭이 localStorage 를 고쳤을 때만** 나는
  // 이벤트라, 이 하니스처럼 인스턴스 둘이 한 store 를 공유할 때 그 상황을 그대로 만들 수 있다.
  const winHandlers = {};
  const addEventListener = (n, fn) => { (winHandlers[n] ||= []).push(fn); };

  const inner = new Function(
    "localStorage", "location", "history", "crypto", "fetch", "document", "confirm", "addEventListener",
    "window", "sessionStorage",
    src,
  )(localStorage, location, history, crypto, fetch, document, () => confirmAnswer, addEventListener, window, sessionStorage);

  return {
    ...inner, store, session, calls, document, segs, location, window, replaced, reloads,
    fireStorage: (key, newValue) => { for (const fn of winHandlers.storage || []) fn({ key, newValue }); },
    fireOnline: () => { for (const fn of winHandlers.online || []) fn({}); },
    onlineHandlers: () => (winHandlers.online || []).length,
    setRoutes: (fn) => { route = fn; },
    setConfirm: (v) => { confirmAnswer = v; },
    deletes: (path) => calls.filter((c) => c.method === "DELETE" && c.path === path).length,
  };
}

// 로그인한 채로 앱을 띄운다. 실제 순서 그대로: onAppReady → 로그인 확인 → 화면 → 동기화.
const LOGGED_IN = () => ({ "shh-via": "kakao", "shh-me": "u1", "shh-uid": "u1", "shh-dirty": "0", "shh-bookver": "3" });
const BOOK_OK = { words: [], version: 3, name: "", me: "u1", pro: false, master: false };
const FRIENDS_OK = {
  code: "invite000", friends: [{ uid: "u2", name: "친구1", count: 2 }],
  in: [{ uid: "u3", name: "친구2" }], out: [{ uid: "u4", name: "친구3" }],
};
// ⚠️ **본문을 복사해서 준다.** 안 하면 화면 코드가 손에 든 목록을 고칠 때(`DATA.code = …`,
//    `f.count = …`) **픽스처 원본이 바뀌고**, 그 오염이 다음 테스트로 넘어간다. 실제로 겪었다 —
//    회전 테스트가 `FRIENDS_OK.code` 를 "new111" 로 바꿔 놓아서, 뒤 테스트의 GET /friends 가
//    그 값을 돌려줬다. 진짜 서버는 매번 새 응답을 만든다.
const defaultRoutes = (m, p) => {
  if (p === "/health") return { status: 200, body: { ok: true, build: CLIENT_BUILD, ready: true, signupReady: true, providers: ["kakao", "naver", "google"] } };
  if (p === "/book" && m === "GET") return { status: 200, body: structuredClone(BOOK_OK) };
  if (p === "/friends" && m === "GET") return { status: 200, body: structuredClone(FRIENDS_OK) };
  return { status: 200, body: { ok: true } };
};

async function boot(o = {}) {
  const c = loadClient({ store: o.store ?? LOGGED_IN(), routes: o.routes || defaultRoutes, loc: o.loc });
  for (const fn of c.HOOKS.ready) await fn();
  await tick();
  return c;
}

// 홈의 카드가 가운데서 잘리던 자리(2026-12-31). 다른 화면에 있는 동안 계정 상태가 바뀌어도
// 숨겨 둔 단어장 칸이 켜지면 안 된다. 재는 곳은 아래 「홈에 있는 동안」 시험이다.
// 친구 목록 화면을 실제 경로로 연다: 「우리」 화면의 갈래 버튼을 누른다.
const openFriends = (c) => { c.segs[1].click(); return c.document.getElementById("friends"); };

// 한 개가 실패해도 나머지를 끝까지 돈다. **수정 전에 무엇이 red 이고 무엇이 이미 green 인지**를
// 한 번에 봐야 하기 때문이다(하나에서 멈추면 그 목록을 못 만든다).
// 실패가 하나라도 있으면 마지막에 exit 1 — 그래야 npm test 가 여전히 초록불에 속지 않는다.
const RESULTS = [];
let n = 0;
async function T(name, fn) {
  try { await fn(); RESULTS.push([true, name]); }
  catch (e) { RESULTS.push([false, name, e.message]); }
  n++;
}

// ══ red 1~2 · 로그아웃은 서버가 확인해 줄 때만 (결정 ① = A) ══════════════
for (const [label, resp] of [["500", { status: 500 }], ["네트워크 끊김", { throw: true }],
                             ["시간 초과", { throwName: "TimeoutError" }]]) {
  await T(`로그아웃 ${label} — 화면만 로그아웃되지 않는다`, async () => {
    const c = await boot();
    c.setRoutes((m, p) => (m === "DELETE" && p === "/session" ? resp : defaultRoutes(m, p)));
    findText(c.document.getElementById("settings"), "로그아웃").click();
    await tick(12);
    assert.equal(c.store["shh-via"], "kakao", "서버가 못 끊었는데 화면만 로그아웃했다");
    assert.ok(!c.TOASTS.includes("로그아웃했어요"), "실패했는데 성공했다고 말한다");
    assert.ok(c.TOASTS.length, "아무 말도 안 한다 — 눌렀는데 왜 그대로인지 알 수 없다");
  });
}

// ══ green 1 · 로그아웃 성공은 그대로 ═══════════════════════════════════
await T("로그아웃 성공 — 정리하고 알린다", async () => {
  const c = await boot();
  findText(c.document.getElementById("settings"), "로그아웃").click();
  await tick(12);
  assert.equal(c.store["shh-via"], undefined, "로그아웃 성공인데 로그인 표시가 남았다");
  assert.equal(c.store["shh-name"], undefined, "로그아웃이 계정에 딸린 값을 안 지웠다");
  assert.ok(c.TOASTS.includes("로그아웃했어요"), "로그아웃 성공을 안 알린다");
  assert.equal(c.HOOKS.stash, "로그인 전", "담기 줄이 아직 로그인한 줄 안다");
});

// ══ red 3~6 · 계정 삭제가 실패하면 지웠다고 말하지 않는다 ═══════════════
for (const status of [401, 403, 429, 500]) {
  await T(`계정 삭제 ${status} — 지웠다고 말하지 않는다`, async () => {
    const c = await boot();
    c.setRoutes((m, p) => (m === "DELETE" && p === "/me" ? { status } : defaultRoutes(m, p)));
    findText(c.document.getElementById("account"), "계정 삭제").click();
    await tick(12);
    assert.ok(!c.TOASTS.includes("계정을 지웠어요"),
      '서버가 거절했는데 "지웠어요"라고 말한다 — 단어장·친구가 그대로 남아 있다');
    // 401 은 apiCall 이 세션 만료로 정리한다(정상). 그 밖의 실패는 로그인 상태를 유지해야 한다.
    if (status !== 401) assert.equal(c.store["shh-via"], "kakao", "실패인데 로그아웃시켰다");
  });
}

// ══ green 2 · 계정 삭제 성공은 그대로 ══════════════════════════════════
await T("계정 삭제 성공 — 정리하고 알린다", async () => {
  const c = await boot();
  findText(c.document.getElementById("account"), "계정 삭제").click();
  await tick(12);
  assert.equal(c.store["shh-via"], undefined, "계정 삭제 성공인데 로그인 표시가 남았다");
  assert.ok(c.TOASTS.includes("계정을 지웠어요"), "계정 삭제 성공을 안 알린다");
});

// ══ red 7~9 · 친구 거절·취소·끊기가 실패하면 목록에서 지우지 않는다 ══════
// 지금은 결과를 안 봐서 행이 사라진다 — 사용자는 "끊었다"고 믿지만 상대에겐 내 단어장이 계속 보인다.
const WITHDRAW = [["거절", "u3", "친구2"], ["취소", "u4", "친구3"], ["끊기", "u2", "친구1"]];
for (const [label, resp] of [["429", { status: 429 }], ["500", { status: 500 }], ["오프라인", { throw: true }]]) {
  for (const [btn, uid, who] of WITHDRAW) {
    await T(`친구 ${btn} ${label} — 목록에서 지우지 않는다`, async () => {
      const c = await boot();
      const box = openFriends(c);
      c.setRoutes((m, p) => (m === "DELETE" && p === `/friends/${uid}` ? resp : defaultRoutes(m, p)));
      findText(box, btn).click();
      await tick(12);
      c.segs[1].click();   // 다시 그린다 — 손에 든 목록(DATA)이 진짜로 안 바뀌었는지 본다
      assert.ok(allText(c.document.getElementById("friends")).includes(who),
        "서버가 못 지웠는데 목록에서 사라졌다 — 관계는 서버에 그대로 남아 있다");
      assert.ok(c.TOASTS.some((t) => t.includes("다시 눌러주세요")), "실패를 알리지 않는다");
    });
  }
}

// ══ green 6 · 401 만은 다르다 — 세션이 죽은 것이라 화면 전체가 로그아웃으로 돌아간다 ══
// 행이 사라지는 게 아니라 목록 자체가 닫힌다. 실패 안내를 덧붙이면 "로그아웃됐다"와
// "못 지웠다"가 겹쳐 무슨 일이 일어났는지 더 헷갈린다.
await T("친구 거절 401 — 세션 만료로 화면이 로그아웃된다", async () => {
  const c = await boot();
  const box = openFriends(c);
  c.setRoutes((m, p) => (m === "DELETE" && p === "/friends/u3" ? { status: 401 } : defaultRoutes(m, p)));
  findText(box, "거절").click();
  await tick(12);
  c.segs[1].click();
  assert.equal(c.store["shh-via"], undefined, "401 인데 로그인 표시가 남았다");
  assert.equal(c.HOOKS.stash, "로그인 전", "세션이 죽었는데 담기 줄이 아직 로그인한 줄 안다");
  assert.ok(allText(c.document.getElementById("friends")).includes("로그인하면"),
    "세션이 죽었는데 친구 목록을 계속 보여준다");
});

// ══ green 3 · 404 는 "이미 그런 관계가 없다" = 성공으로 수렴 ═══════════
// worker/index.js 의 DELETE /friends/:id 는 지운 행이 0개일 때 404 를 낸다.
// 이걸 실패로 묶으면 이미 사라진 관계의 유령 행을 영영 못 지운다.
await T("친구 끊기 404 — 이미 없는 관계는 목록에서도 지운다", async () => {
  const c = await boot();
  const box = openFriends(c);
  c.setRoutes((m, p) => (m === "DELETE" && p === "/friends/u2" ? { status: 404, body: { error: "그 요청은 처리할 수 없어요", code: "not_actionable" } } : defaultRoutes(m, p)));
  findText(box, "끊기").click();
  await tick(12);
  assert.ok(!allText(c.document.getElementById("friends")).includes("친구1"),
    "404(이미 관계 없음)인데 목록에 유령 행이 남았다");
});

// ══ red 10 · 같은 버튼을 두 번 눌러도 요청은 한 번 ═════════════════════
await T("친구 거절 중복 클릭 — 요청은 한 번만", async () => {
  const c = await boot();
  const box = openFriends(c);
  let release;
  c.setRoutes((m, p) => (m === "DELETE" && p === "/friends/u3"
    ? new Promise((r) => { release = () => r({ status: 200, body: { ok: true } }); })
    : defaultRoutes(m, p)));
  const b = findText(box, "거절");
  b.click(); b.click();
  await tick();
  assert.equal(c.deletes("/friends/u3"), 1, "중복 클릭이 요청을 두 번 보냈다 — 두 번째는 404 를 받는다");
  release?.();
});

// ══ red 11 · 두 번째 409 도 충돌이다. 저장 완료로 치면 단어가 사라진다 ══
await T("연속 409 — 두 번째도 충돌이면 저장 완료가 아니다", async () => {
  const store = { ...LOGGED_IN(), "shh-dirty": "1" };
  let puts = 0;
  const c = await boot({
    store,
    routes: (m, p) => {
      if (m === "PUT" && p === "/book") {
        puts++;
        return { status: 409, body: puts === 1 ? { words: ["나"], version: 5 } : { words: ["나", "다"], version: 7 } };
      }
      return defaultRoutes(m, p);
    },
  });
  c.setBook(["가"]);
  c.HOOKS.bookChanged(["가"]);
  await sleep(900);
  await tick(12);
  assert.equal(puts, 2, "재시도가 안 나갔다 — 이 테스트의 전제가 깨졌다");
  assert.equal(c.store["shh-dirty"], "1",
    "두 번째도 409(저장 실패)인데 '저장 끝'으로 표시했다 — 다음 동기화가 로컬을 서버 것으로 덮는다");
  assert.ok(!c.TOASTS.includes("다른 기기에서 담은 단어와 합쳤어요"),
    "저장이 안 됐는데 합쳤다고 말한다");
});

// ══ red 12 + green 4 · 저장이 날아간 뒤에 담은 단어는 아직 저장 전이다 ══
// 저장 요청이 날아간 **뒤에** 단어를 하나 더 담고, 그 다음에 첫 응답이 성공으로 도착한 상태.
// localRevision(편집 세대)과 serverVersion(서버가 센 번호)은 여기서 갈라진다.
async function staleSave() {
  const store = { ...LOGGED_IN(), "shh-dirty": "1" };
  let release;
  const c = await boot({
    store,
    routes: (m, p) => (m === "PUT" && p === "/book"
      ? new Promise((r) => { release = () => r({ status: 200, body: { ok: true, version: 4 } }); })
      : defaultRoutes(m, p)),
  });
  c.setBook(["가"]);
  c.HOOKS.bookChanged(["가"]);
  await sleep(900);          // 첫 저장이 날아가고 응답을 기다리는 중
  c.setBook(["가", "나"]);
  c.HOOKS.bookChanged(["가", "나"]);   // 응답 오기 전에 한 단어 더 담았다
  release();
  await tick(12);
  return c;
}

await T("저장 중 편집 — dirty 를 미리 지우지 않는다", async () => {
  const c = await staleSave();
  assert.equal(c.store["shh-dirty"], "1",
    "저장 중에 담은 단어가 아직 서버에 없는데 '저장 끝'으로 표시했다 — 앱을 닫으면 그 단어가 사라진다");
});

// ══ green 4 · 낡은 요청이어도 서버 버전은 반영한다 ═════════════════════
// **서버가 저장에 성공한 것은 사실**이다. 이 값을 버리면 다음 저장이 옛 번호를 들고 나가
// 반드시 409 를 맞고, 합집합 병합이 돌아 다른 기기에서 지운 단어가 되살아난다.
await T("저장 중 편집 — 그래도 서버 버전은 받아 적는다", async () => {
  const c = await staleSave();
  assert.equal(c.store["shh-bookver"], "4",
    "성공 응답의 서버 버전을 버렸다 — 다음 저장이 옛 번호로 나가 불필요한 충돌이 난다");
});

// ══ red 13 · 탭 두 개. 늦게 온 응답이 서버 버전을 되돌리면 안 된다 ══════
// 같은 기기의 탭 두 개는 localStorage 를 공유한다(= 아래 store 하나). 단일 요청 큐는 탭 안에서만
// 들기 때문에 이 경합은 큐로 막히지 않는다. 버전은 **더 큰 값만** 받아야 한다.
await T("탭 두 개 — 늦게 온 응답이 서버 버전을 되돌리지 않는다", async () => {
  const store = { ...LOGGED_IN(), "shh-dirty": "1" };
  let releaseA;
  const routesA = (m, p) => (m === "PUT" && p === "/book"
    ? new Promise((r) => { releaseA = () => r({ status: 200, body: { ok: true, version: 4 } }); })
    : defaultRoutes(m, p));
  const routesB = (m, p) => (m === "PUT" && p === "/book"
    ? { status: 200, body: { ok: true, version: 7 } }
    : defaultRoutes(m, p));

  const a = loadClient({ store, routes: routesA });
  for (const fn of a.HOOKS.ready) await fn();
  const b = loadClient({ store, routes: routesB });
  for (const fn of b.HOOKS.ready) await fn();
  await tick();

  a.setBook(["가"]); a.HOOKS.bookChanged(["가"]);
  await sleep(900);                       // A 의 저장이 날아갔다(응답 대기)
  b.setBook(["가", "나"]); b.HOOKS.bookChanged(["가", "나"]);
  await sleep(900);
  await tick(12);
  assert.equal(store["shh-bookver"], "7", "이 테스트의 전제가 깨졌다 — B 의 저장이 안 끝났다");
  releaseA();
  await tick(12);
  assert.equal(store["shh-bookver"], "7",
    "늦게 온 응답이 서버 버전을 되돌렸다 — 다음 저장이 옛 번호로 나가 충돌한다");
});

// ══ green 5 · 서버가 제공자를 하나도 안 준다면 버튼을 그리지 않는다 ══════
// 지금 라이브가 이 상태다(providers: []). 반환 형태를 건드리는 이번 작업이 이 판정을
// 소리 없이 뒤집기 쉬워서 못 박아 둔다.
await T("providers 가 비면 로그인 버튼을 그리지 않는다", async () => {
  const c = await boot({
    store: {},
    routes: (m, p) => (p === "/health"
      ? { status: 200, body: { ok: true, build: CLIENT_BUILD, ready: false, providers: [] } }
      : defaultRoutes(m, p)),
  });
  const box = c.document.getElementById("mypage");
  assert.ok(!findText(box, "카카오로 로그인"), "설정된 제공자가 없는데 로그인 버튼을 그렸다");
  assert.ok(allText(box).includes("로그인을 준비 중"), "버튼도 안 그리고 이유도 안 말한다");
});

// ══ red · 서버에 못 물어봤으면 되는 척하지 않는다(fail-closed) ══════════
// 예전에는 이 경우 오히려 버튼 셋을 다 그렸다("아직 모르니 숨기지 말자") — 사용자가 얻는 것은
// 눌러도 503 만 나는 버튼이었다. **문구는 providers:[] 와 달라야 한다**: 원인이 다르면
// 사용자가 할 일도 다르다(다시 시도할 일 vs 기다릴 일).
for (const [label, resp] of [["연결 실패", { throw: true }], ["시간 초과", { throwName: "TimeoutError" }],
                             ["503", { status: 503 }]]) {
  await T(`/health ${label} — 로그인 버튼을 그리지 않고 이유를 말한다`, async () => {
    const c = await boot({ store: {}, routes: (m, p) => (p === "/health" ? resp : defaultRoutes(m, p)) });
    const box = c.document.getElementById("mypage");
    for (const k of ["카카오", "네이버", "구글"]) {
      assert.ok(!findText(box, `${k}로 로그인`), `서버에 못 물어봤는데 ${k} 버튼을 그렸다`);
    }
    const t = allText(box);
    assert.ok(t.includes("연결할 수 없어"), "왜 로그인이 안 되는지 말하지 않는다");
    assert.ok(!t.includes("로그인을 준비 중"), "연결 실패를 '준비 중'이라고 말한다 — 원인이 다르다");
    assert.ok(t.includes("사전과 연습은 그대로"), "로그인만 닫는다는 걸 안 알린다 — 앱이 죽은 줄 안다");
  });
}

// ══ P0-4 · 탭 두 개에서 계정을 바꿔도 단어장이 안 섞인다 ═════════════════
// 쿠키는 탭이 아니라 브라우저 전체가 공유한다. 그래서 탭 B 에서 계정을 바꾸면 탭 A 의 요청도
// 새 계정의 쿠키로 나간다 — 탭 A 는 그걸 모른 채 앞 계정 단어장을 저장한다.
// 문지기를 둘 둔다: ① 저장 요청이 **자기가 믿는 계정**을 말하고 서버가 대조한다(test-friends 96~100)
//                  ② 탭이 다른 탭의 계정 변경을 storage 로 알아채고 자동 저장을 멈춘다
{
  // 두 인스턴스가 같은 store 를 쓴다 = 한 브라우저의 탭 두 개.
  const twoTabs = async (routesA, routesB, store) => {
    const a = loadClient({ store, routes: routesA });
    for (const fn of a.HOOKS.ready) await fn();
    const b = loadClient({ store, routes: routesB });
    for (const fn of b.HOOKS.ready) await fn();
    await tick(12);
    return { a, b };
  };

  await T("탭 A 는 자기가 믿는 계정을 저장 요청에 실어 보낸다", async () => {
    const puts = [];
    const c = await boot({
      routes: (m, p, opt) => {
        if (m === "PUT" && p === "/book") { puts.push(JSON.parse(opt.body)); return { status: 200, body: { ok: true, version: 4 } }; }
        return defaultRoutes(m, p);
      },
    });
    c.setBook(["가"]); c.HOOKS.bookChanged(["가"]);
    await sleep(900); await tick(12);
    assert.equal(puts.length, 1, "저장이 안 나갔다 — 이 테스트의 전제가 깨졌다");
    assert.equal(puts[0].me, "u1", "저장 요청이 자기가 누구라고 믿는지 말하지 않는다 — 서버가 대조할 근거가 없다");
  });

  await T("계정이 확인되지 않은 탭은 자동 저장을 아예 안 보낸다", async () => {
    // 로그인 표시는 있는데 서버가 누구인지 아직 말해준 적이 없다(shh-me 없음).
    // 이 상태로 저장하면 **틀렸는지 맞았는지 서버도 못 가린다** — 그러면 보내지 않는 쪽이 맞다.
    const store = { "shh-via": "kakao", "shh-uid": "", "shh-dirty": "0" };
    const c = await boot({ store, routes: (m, p) => (m === "GET" && p === "/book" ? { throw: true } : defaultRoutes(m, p)) });
    c.setBook(["가"]); c.HOOKS.bookChanged(["가"]);
    await sleep(900); await tick(12);
    assert.equal(c.calls.filter((x) => x.method === "PUT" && x.path === "/book").length, 0,
      "내가 누구인지도 모르는 채로 저장을 보냈다 — 남의 계정에 쌓일 수 있다");
    assert.equal(c.store["shh-dirty"], "1", "안 보냈으면 '아직 저장 안 됨'으로 남아야 다음에 올라간다");
  });

  // 계정을 가리키는 값이 **둘**이다(`shh-me` = 서버가 말해 준 id, `shh-uid` = 마지막으로 맞춰 둔 id).
  // 실제 로그인은 둘을 잇달아 쓰지만, 그 사이에는 **하나만 바뀐 순간**이 있고 storage 이벤트는
  // 그 순간마다 따로 난다. 한쪽만 보면 그 창을 통째로 놓친다 —
  // 실제로 브라우저에서 `shh-uid` 만 바꿔 보고 이 구멍을 찾았다(단위 테스트는 둘 다 바꿔서 통과했다).
  for (const [label, keys] of [
    ["둘 다 바뀜", { "shh-uid": "u9", "shh-me": "u9" }],
    ["shh-uid 만 먼저 바뀜", { "shh-uid": "u9" }],
    ["shh-me 만 먼저 바뀜", { "shh-me": "u9" }],
    ["다른 탭이 로그아웃함", { "shh-via": null, "shh-me": null }],
  ]) {
    await T(`다른 탭의 계정 변경(${label}) — 이 탭은 자동 저장을 멈춘다`, async () => {
      const store = { ...LOGGED_IN(), "shh-dirty": "0" };
      const { a } = await twoTabs(defaultRoutes, defaultRoutes, store);
      for (const [k, v] of Object.entries(keys)) {
        if (v === null) delete store[k]; else store[k] = v;
        a.fireStorage(k, v);
      }
      await tick(4);
      const before = a.calls.filter((x) => x.method === "PUT" && x.path === "/book").length;
      a.setBook(["가"]); a.HOOKS.bookChanged(["가"]);
      await sleep(900); await tick(12);
      assert.equal(a.calls.filter((x) => x.method === "PUT" && x.path === "/book").length, before,
        "다른 탭이 계정을 바꿨는데 앞 계정 단어장을 그대로 올렸다");
      assert.equal(store["shh-dirty"], "1", "안 보냈으면 '아직 저장 안 됨'으로 남아야 한다");
    });
  }

  await T("서버가 '계정이 바뀌었다'고 하면 합치지 않고 저장 실패로 남긴다", async () => {
    const store = { ...LOGGED_IN(), "shh-dirty": "1" };
    const c = await boot({
      store,
      routes: (m, p) => (m === "PUT" && p === "/book"
        ? { status: 409, body: { error: "다른 계정으로 로그인돼 있어요", accountChanged: true } }
        : defaultRoutes(m, p)),
    });
    c.setBook(["가"]); c.HOOKS.bookChanged(["가"]);
    await sleep(900); await tick(12);
    assert.equal(c.store["shh-dirty"], "1", "저장이 거절됐는데 '저장 끝'으로 표시했다");
    assert.ok(!c.TOASTS.includes("다른 기기에서 담은 단어와 합쳤어요"),
      "계정이 바뀐 것을 기기 충돌로 오해해 **남의 단어장과 합쳤다**");
    assert.ok(c.TOASTS.some((t) => t.includes("계정")), "왜 저장이 안 됐는지 말하지 않는다");
  });
}

// ══ P1-3 · 로그인 왕복 요청도 언젠가 끝난다 ═══════════════════════════════
// apiExchange 와 apiLogoutRaw 만 공통 request() 를 안 거친다(아직 로그인 표시가 없는 자리라서).
// 그래서 이 둘만 **시간 제한이 없었다.** 응답이 영원히 안 오면 onAppReady 가 끝나지 않고,
// 그러면 로그인·친구·동기화가 통째로 안 붙은 채 화면만 떠 있다.
{
  const CODE_BACK = { search: "?code=test-code&state=test-state" };

  // 시간 초과와 진짜 4xx/5xx 는 **다른 일**이다 — 하나는 다시 시도할 일, 하나는 기다릴 일이다.
  for (const [label, resp, want] of [
    ["시간 초과", { throwName: "TimeoutError" }, "연결"],
    ["네트워크 끊김", { throw: true }, "연결"],
    ["502", { status: 502 }, "로그인에 실패"],
  ]) {
    await T(`OAuth 교환 ${label} — 끝나고, 원인에 맞게 말한다`, async () => {
      const done = await Promise.race([
        boot({ store: {}, loc: CODE_BACK, routes: (m, p) => (p.startsWith("/exchange") ? resp : defaultRoutes(m, p)) }),
        sleep(3000).then(() => null),
      ]);
      assert.ok(done, "OAuth 교환이 안 끝나 앱 초기화가 멈췄다");
      assert.ok(done.TOASTS.some((t) => t.includes(want)),
        `${label} 인데 안 맞는 말을 한다: ${JSON.stringify(done.TOASTS)}`);
      assert.equal(done.store["shh-via"], undefined, "교환이 실패했는데 로그인 표시를 세웠다");
    });
  }

  // nonce 가 안 맞으면 서버에 세션을 끊으라고 알린다. 그 요청이 안 끝나면 앱 전체가 멈춘다 —
  // **로그아웃 요청 하나 때문에 앱이 안 뜨는 것**이 가장 나쁜 결과다.
  const nonceMismatch = (routes) => boot({
    store: { "shh-nonce": "내가-적어둔-값" },
    loc: { hash: "#login=ok&via=kakao&n=남이-보낸-값" },
    routes,
  });

  await T("nonce 불일치 뒤 raw 로그아웃이 시간 초과여도 앱 초기화는 끝난다", async () => {
    const done = await Promise.race([
      nonceMismatch((m, p) => (m === "DELETE" && p === "/session" ? { throwName: "TimeoutError" } : defaultRoutes(m, p))),
      sleep(3000).then(() => null),
    ]);
    assert.ok(done, "raw 로그아웃이 안 끝나 앱 초기화가 영원히 멈췄다");
    assert.equal(done.store["shh-via"], undefined, "nonce 가 안 맞는데 로그인 표시를 세웠다");
    assert.ok(done.TOASTS.some((t) => t.includes("맞지 않아요")), "왜 로그인이 안 됐는지 말하지 않는다");
  });

  // 위 검사는 "시간이 초과되면 어떻게 되나"를 잰다. **초과될 수단이 실제로 붙어 있는지**는
  // 따로 봐야 한다 — 스텁은 진짜 12초를 세지 않으므로 둘을 한 검사로 묶으면 한쪽이 빈다.
  await T("로그인 왕복 요청에도 끊을 수단(AbortSignal)이 붙는다", async () => {
    const c = await nonceMismatch(defaultRoutes);
    const raw = c.calls.find((x) => x.method === "DELETE" && x.path === "/session");
    assert.ok(raw, "nonce 가 안 맞는데 서버 세션을 안 끊었다 — 화면만 로그아웃이고 서버는 로그인이다");
    assert.ok(raw.aborts, "raw 로그아웃에 시간 제한이 없다 — 응답이 안 오면 앱이 안 뜬다");
    const ex = (await boot({
      store: {}, loc: { search: "?code=test-code&state=test-state" },
      routes: (m, p) => (p.startsWith("/exchange") ? { status: 502 } : defaultRoutes(m, p)),
    })).calls.find((x) => x.path.startsWith("/exchange"));
    assert.ok(ex && ex.aborts, "OAuth 교환에 시간 제한이 없다 — 영원히 기다릴 수 있다");
  });
}

// ══ P0-3 · 탭 두 개. 내 저장 성공이 **다른 탭의 편집**을 지우지 않는다 ═══
// `shh-dirty` 는 localStorage 라 탭이 함께 쓰는데, "그 사이에 또 고쳤나"를 재는 편집 세대는
// 탭 안의 변수였다. 그래서 A 의 저장이 성공하면 A 는 **자기 편집만** 보고 공용 dirty 를 0 으로
// 만들었다 — 그 사이 B 가 담은 단어는 아직 서버에 없는데 "저장 끝"이 된다.
// B 의 저장이 실패(오프라인)하면 그 단어는 다음 동기화에서 pull 로 덮여 **사라진다.**
await T("탭 두 개 — 다른 탭의 편집을 내 저장 성공이 지우지 않는다", async () => {
  const store = { ...LOGGED_IN(), "shh-dirty": "0" };
  let releaseA;
  const a = loadClient({
    store,
    routes: (m, p) => (m === "PUT" && p === "/book"
      ? new Promise((r) => { releaseA = () => r({ status: 200, body: { ok: true, version: 4 } }); })
      : defaultRoutes(m, p)),
  });
  // B 는 오프라인이다 — B 가 자기 편집을 스스로 올려 dirty 를 지우면 이 경합이 안 보인다.
  const b = loadClient({
    store,
    routes: (m, p) => (m === "PUT" && p === "/book" ? { throw: true } : defaultRoutes(m, p)),
  });
  for (const fn of a.HOOKS.ready) await fn();
  for (const fn of b.HOOKS.ready) await fn();
  await tick();

  a.setBook(["가"]); a.HOOKS.bookChanged(["가"]);
  await sleep(900);                                    // A 의 저장이 날아갔다(응답 대기)
  b.setBook(["가", "나"]); b.HOOKS.bookChanged(["가", "나"]);   // 다른 탭이 한 단어 더 담았다
  await tick(4);
  assert.equal(store["shh-dirty"], "1", "이 테스트의 전제가 깨졌다 — B 의 편집이 dirty 를 안 세웠다");
  releaseA();
  await sleep(900);
  await tick(12);
  assert.equal(store["shh-dirty"], "1",
    "다른 탭이 담은 단어가 아직 서버에 없는데 '저장 끝'으로 표시했다 — 그 탭을 닫으면 그 단어가 사라진다");
});

// ══ P0-1 · 친구 목록이 「불러오는 중」에서 멈추지 않는다 ══════════════════
// 사용자가 실제로 겪은 증상이다: 「우리 → 친구」에서 `불러오는 중이에요…` 만 계속 남고
// 오류도 재시도도 없었다. 원인은 308ea43 세대의 renderFriends 다 —
//   apiFriends().then((d) => { if (d) { … } });
// **else 도 catch 도 finally 도 없다.** 그 세대의 apiCall 은 401·5xx·오프라인·파싱 실패를
// 전부 null 하나로 돌려줬으므로, 실패하면 화면이 영원히 로딩에 머문다.
// 그 세대가 아직 도는 이유는 P0-2(서비스워커 캐시 세대)다.
//
// 아래는 **어떤 실패에서도 로딩이 끝나고 사람이 할 수 있는 다음 행동이 남는지**를 잰다.
const FRIENDS_GETS = (c) => c.calls.filter((x) => x.method === "GET" && x.path === "/friends").length;
const LOADING = "불러오는 중";
const FRIENDS_EMPTY = { code: "invite000", friends: [], in: [], out: [] };

for (const [label, resp] of [
  ["401", { status: 401, body: { error: "로그인이 필요해요" } }],
  ["403", { status: 403 }], ["429", { status: 429 }], ["500", { status: 500 }],
  ["네트워크 끊김", { throw: true }], ["시간 초과", { throwName: "TimeoutError" }],
  ["JSON 파싱 실패", { status: 200, badJson: true }],
]) {
  await T(`친구 목록 ${label} — 로딩에서 멈추지 않는다`, async () => {
    const c = await boot({ routes: (m, p) => (m === "GET" && p === "/friends" ? resp : defaultRoutes(m, p)) });
    const box = openFriends(c);
    await tick(12);
    const t = allText(box);
    assert.ok(!t.includes(LOADING), `${label} 인데 '불러오는 중'에 멈춰 있다 — 사용자가 끝을 못 본다`);
    // 401 은 세션이 죽은 것이라 화면 전체가 로그인 안내로 돌아간다(재시도가 아니라 로그인이 할 일이다).
    if (label === "401") {
      assert.ok(t.includes("로그인하면"), "세션이 죽었는데 친구 화면을 그대로 둔다");
      assert.equal(c.store["shh-invite"], undefined, "세션이 죽었는데 앞 계정 초대 코드가 남았다");
    } else {
      assert.ok(findText(box, "다시 시도"), `${label} 인데 다시 시도할 방법이 없다`);
    }
  });
}

// 서버가 2xx 를 줬어도 **모양이 다르면 목록이 아니다.** 경계에서 안 보면 화면을 그리다
// 도중에 예외가 나고, 그러면 로딩 문구가 지워지지도 채워지지도 않은 채 남는다.
for (const [label, body] of [
  ["friends 누락", { code: "c1", in: [], out: [] }],
  ["in 이 배열이 아님", { code: "c1", friends: [], in: "nope", out: [] }],
  ["out 이 null", { code: "c1", friends: [], in: [], out: null }],
  ["code 가 문자열이 아님", { code: 7, friends: [], in: [], out: [] }],
  ["본문이 배열", []],
  ["본문이 빈 객체", {}],
]) {
  await T(`친구 목록 스키마 위반(${label}) — 목록으로 받아들이지 않는다`, async () => {
    const c = await boot({ routes: (m, p) => (m === "GET" && p === "/friends" ? { status: 200, body } : defaultRoutes(m, p)) });
    const box = openFriends(c);
    await tick(12);
    const t = allText(box);
    assert.ok(!t.includes(LOADING), "이상한 응답을 받고 로딩에 멈춰 있다");
    assert.ok(findText(box, "다시 시도"), "이상한 응답인데 다시 시도할 방법이 없다");
    assert.ok(!c.store["shh-invite"] || typeof c.store["shh-invite"] === "string" && c.store["shh-invite"] !== "undefined",
      "코드가 아닌 값을 초대 코드로 저장했다 — 그 링크는 아무 데도 안 닿는다");
  });
}

await T("친구 목록 200 정상 — 목록이 나온다", async () => {
  const c = await boot();
  const box = openFriends(c);
  await tick(12);
  const t = allText(box);
  assert.ok(!t.includes(LOADING), "성공했는데 로딩이 남아 있다");
  assert.ok(t.includes("친구1"), "목록이 안 나온다");
});

await T("친구 목록 200 빈 목록 — 로딩이 아니라 안내를 보여준다", async () => {
  const c = await boot({ routes: (m, p) => (m === "GET" && p === "/friends" ? { status: 200, body: FRIENDS_EMPTY } : defaultRoutes(m, p)) });
  const box = openFriends(c);
  await tick(12);
  const t = allText(box);
  assert.ok(!t.includes(LOADING), "빈 목록인데 로딩에 멈춰 있다");
  assert.ok(t.includes("아직 친구가 없어요"), "빈 목록 안내가 없다 — 고장인지 빈 건지 알 수 없다");
});

await T("badge 갱신과 목록 열기가 겹쳐도 GET 은 한 번", async () => {
  let release;
  const c = loadClient({
    store: LOGGED_IN(),
    routes: (m, p) => (m === "GET" && p === "/friends"
      ? new Promise((r) => { release = () => r({ status: 200, body: FRIENDS_OK }); })
      : defaultRoutes(m, p)),
  });
  c.HOOKS.ready.forEach((fn) => fn());   // await 하지 않는다 — 응답이 아직 안 왔을 때를 만든다
  await tick();
  openFriends(c);                        // 화면 진입도 같은 목록을 원한다
  await tick();
  assert.equal(FRIENDS_GETS(c), 1, "같은 목록을 두 번 물어봤다 — 열 때마다 요청이 늘어난다");
  release();
  await tick(12);
  assert.ok(allText(c.document.getElementById("friends")).includes("친구1"), "하나로 합친 응답이 화면에 안 닿았다");
});

await T("실패 뒤 다시 시도 — 성공하면 목록이 나온다", async () => {
  let fail = true;
  const c = await boot({
    routes: (m, p) => (m === "GET" && p === "/friends"
      ? (fail ? { status: 500 } : { status: 200, body: FRIENDS_OK })
      : defaultRoutes(m, p)),
  });
  const box = openFriends(c);
  await tick(12);
  const retry = findText(box, "다시 시도");
  assert.ok(retry, "재시도 버튼이 없다");
  fail = false;
  retry.click();
  await tick(12);
  const t = allText(c.document.getElementById("friends"));
  assert.ok(t.includes("친구1"), "다시 시도했는데 목록이 안 나온다 — 실패가 영구히 붙었다");
  assert.ok(!t.includes(LOADING), "다시 시도 뒤에도 로딩이 남아 있다");
});

await T("친구 갈래를 떠난 뒤 늦게 온 응답이 내 단어장 화면을 덮지 않는다", async () => {
  let release;
  const c = loadClient({
    store: LOGGED_IN(),
    routes: (m, p) => (m === "GET" && p === "/friends"
      ? new Promise((r) => { release = () => r({ status: 200, body: FRIENDS_OK }); })
      : defaultRoutes(m, p)),
  });
  c.HOOKS.ready.forEach((fn) => fn());
  await tick();
  openFriends(c);            // 친구 갈래 — 로딩
  await tick();
  c.segs[0].click();         // 내 단어장으로 떠난다
  await tick();
  release();
  await tick(12);
  assert.ok(c.document.getElementById("friends").hidden, "떠났는데 늦게 온 응답이 친구 화면을 다시 열었다");
  assert.ok(!c.document.getElementById("wordbook").hidden, "늦게 온 응답이 내 단어장을 가렸다");
});

// ══ P1-2 · 두 번 눌러도 한 번, 늦게 온 답이 지금 화면을 덮지 않는다 ══════
// 철회(거절·취소·끊기)에는 이미 잠금이 있었지만 **수락과 링크 회전에는 없었다.**
// 둘 다 두 번 누르면 두 번째 요청이 이미 없어진 것을 건드린다 — 수락은 404, 회전은
// **방금 만든 코드를 그 자리에서 폐기하고 화면에는 죽은 코드를 남긴다.**
{
  await T("수락 중복 클릭 — 요청은 한 번만", async () => {
    let release;
    const c = await boot();
    const box = openFriends(c);
    c.setRoutes((m, p) => (m === "PUT" && p === "/friends/u3"
      ? new Promise((r) => { release = () => r({ status: 200, body: { ok: true, friend: { count: 1 } } }); })
      : defaultRoutes(m, p)));
    const b = findText(box, "수락");
    b.click(); b.click();
    await tick();
    assert.equal(c.calls.filter((x) => x.method === "PUT" && x.path === "/friends/u3").length, 1,
      "중복 클릭이 수락을 두 번 보냈다 — 두 번째는 이미 친구인 관계를 건드린다");
    release?.();
    await tick(12);
  });

  await T("초대 링크 회전 중복 클릭 — 요청은 한 번만", async () => {
    let release;
    const c = await boot();
    const box = openFriends(c);
    c.setRoutes((m, p) => (m === "POST" && p === "/friends/code"
      ? new Promise((r) => { release = () => r({ status: 200, body: { code: "new111" } }); })
      : defaultRoutes(m, p)));
    const b = findText(box, "초대 링크 새로 만들기");
    b.click(); b.click();
    await tick();
    assert.equal(c.calls.filter((x) => x.method === "POST" && x.path === "/friends/code").length, 1,
      "회전을 두 번 보냈다 — 두 번째가 첫 번째 코드를 죽이고 화면엔 죽은 코드가 남는다");
    release?.();
    await tick(12);
    assert.equal(c.store["shh-invite"], "new111", "회전 결과가 화면·저장소에 안 남았다");
  });

  // 회전에 자기 레이트리밋(분당 5회)이 생겼다 — 이제 이 버튼은 **429 를 받을 수 있다.**
  // 그때 "연결이 안 돼요"라고 말하면 사용자는 와이파이를 확인하러 간다. 원인이 다르면
  // 할 일도 다르다: 여기서 할 일은 잠깐 기다리는 것뿐이다.
  await T("초대 링크 회전이 한도에 걸리면 연결 탓을 하지 않는다", async () => {
    const c = await boot();
    const box = openFriends(c);
    await tick(12);
    c.setRoutes((m, p) => (m === "POST" && p === "/friends/code"
      ? { status: 429, body: { error: "잠시 뒤에 다시 시도해 주세요" } }
      : defaultRoutes(m, p)));
    findText(box, "초대 링크 새로 만들기").click();
    await tick(12);
    assert.ok(!c.TOASTS.some((t) => t.includes("연결이 안 돼요")),
      `한도에 걸렸는데 연결 문제라고 말한다: ${JSON.stringify(c.TOASTS)}`);
    assert.ok(c.TOASTS.some((t) => t.includes("잠시 뒤")), `왜 안 됐는지 말하지 않는다: ${JSON.stringify(c.TOASTS)}`);
    // 그리고 **저장소의 코드를 건드리지 않는다** — 실패했는데 링크가 바뀌면 안 된다.
    assert.equal(c.store["shh-invite"], "invite000", "회전이 실패했는데 손에 든 초대 코드가 바뀌었다");
    // 버튼은 다시 눌러야 하므로 풀려 있어야 한다.
    assert.equal(findText(box, "초대 링크 새로 만들기").disabled, false, "실패했는데 버튼이 잠긴 채로 남았다");
  });

  await T("친구 A 단어장을 열고 B 를 열면, A 의 늦은 응답이 B 화면을 덮지 않는다", async () => {
    const TWO = { code: "invite000", in: [], out: [],
                  friends: [{ uid: "uA", name: "에이", count: 1 }, { uid: "uB", name: "비이", count: 1 }] };
    let releaseA;
    const c = await boot({ routes: (m, p) => (m === "GET" && p === "/friends" ? { status: 200, body: TWO } : defaultRoutes(m, p)) });
    const box = openFriends(c);
    await tick(12);
    c.setRoutes((m, p) => {
      if (p === "/friends/uA/book") return new Promise((r) => { releaseA = () => r({ status: 200, body: { words: [] } }); });
      if (p === "/friends/uB/book") return { status: 200, body: { words: ["가"] } };
      return defaultRoutes(m, p);
    });
    const [openA, openB] = walk(box).filter((e) => e._text === "단어장 보기");
    openA.click();
    await tick();
    openB.click();
    await tick(12);
    releaseA();                      // A 의 응답이 뒤늦게 도착한다
    await tick(12);
    const body = c.document.getElementById("fr-book-body");
    assert.ok(!allText(body).includes("아직 담은 단어가 없어요"),
      "A 의 늦은 응답이 지금 열려 있는 B 의 단어장 화면을 덮었다 — 남의 단어장을 보고 있게 된다");
    assert.equal(c.document.getElementById("fr-book-title")._text, "비이님의 단어장이에요!",
      "제목과 내용이 다른 사람을 가리킨다");
  });
}

// ══ 회원가입 화면 — 준비 중(2026-12-16 · 조각 ③ · 결정19-다) ════════════════════
// 옛 가입 문(약관 체크 · 사람 확인 · 가입 시작)은 닫혔다. 새 길의 화면은 가입 4 ~ 8 이 다 생긴 뒤
// 한 조각에서 짠다 — 그동안 이 화면이 **되지 않는 버튼을 그리지 않는지**와, 로그인 시작이 짝 열쇠
// 요약을 **아직 안 싣는지**를 잰다(결정23-나). (옛 화면 시험 1 ~ 10 은 옛 문과 함께 지웠다.)
await T("회원가입 화면 — 준비 중 안내 · 옛 문 0 · 로그인 시작에 짝 열쇠 0", async () => {
  const settle = async (rounds = 6) => { for (let i = 0; i < rounds; i++) { await tick(4); await sleep(1); } };
  const routes = async (m, p) => {
    if (p === "/health") return { status: 200, body: { ok: true, build: CLIENT_BUILD, ready: true, signupReady: true,
      providers: ["kakao", "naver", "google"], turnstileSiteKey: "0xTEST" } };
    return { status: 200, body: { ok: true } };
  };
  const openApp = async (o = {}) => {
    const c = loadClient({ store: {}, routes, ...o });
    for (const fn of c.HOOKS.ready) await fn();
    await settle();
    return c;
  };
  const gate = (c) => c.document.getElementById("gate");
  const btn = (c, text) => walk(gate(c)).find((e) => e._text === text);
  const hasText = (c, needle) => allText(gate(c)).includes(needle);

  // 1. 게이트의 길은 셋이고, 방침 · 약관 링크가 게이트 안에 있다.
  {
    const c = await openApp();
    assert.ok(btn(c, "가입 준비 중"), "게이트에 「가입 준비 중」이 없다");
    assert.ok(btn(c, "이미 계정이 있어요 — 로그인"), "게이트에 로그인이 없다");
    assert.ok(btn(c, "로그인 없이 둘러보기"), "게이트에 둘러보기가 없다");
    const hrefs = walk(gate(c)).filter((e) => e.tagName === "a").map((e) => e.href);
    assert.ok(hrefs.includes("privacy.html"), "게이트에 개인정보처리방침 링크가 없다");
    assert.ok(hrefs.includes("policies/"), "게이트에 이용약관 링크가 없다");
  }
  // 2. 가입 화면은 준비 중이라고 말하고, 약관 · 옛 가입 문 · 사람 확인 위젯을 부르지 않는다.
  {
    const c = await openApp();
    btn(c, "가입 준비 중").click();
    await settle();
    assert.ok(hasText(c, "새 가입은 준비 중이에요"), "가입 화면이 준비 중이라고 말하지 않는다");
    assert.ok(hasText(c, "사전과 연습은 그대로"), "사전 · 연습이 열려 있다고 말하지 않는다");
    assert.ok(btn(c, "이미 계정이 있어요 — 로그인"), "가입 화면에서 로그인으로 못 간다");
    assert.ok(!walk(gate(c)).some((e) => /가입하기$/.test(e._text || "")), "가입 화면이 되지 않는 가입 버튼을 그렸다");
    assert.ok(!c.calls.some((x) => /^\/signup\/|^\/policies$|^\.\/policies\//.test(x.path)), "가입 화면이 옛 가입 길을 불렀다");
    assert.ok(!c.document.head.children.some((s) => String(s.src || "").includes("challenges.cloudflare.com")),
      "가입 화면이 사람 확인 위젯을 불러왔다");
  }
  // 3. 로그인 시작은 짝 열쇠를 **아직 싣지 않고** 탭 저장소에도 아무것도 두지 않는다(결정23-나).
  //    방침이 「로그인 도중의 값은 로그인이 끝나면 지워집니다」라 약속한다 — 짝 열쇠는 가입 화면 조각에서 방침 새 판과 함께.
  {
    const c = await openApp();
    btn(c, "이미 계정이 있어요 — 로그인").click();
    await settle();
    btn(c, "카카오로 로그인").click();
    await settle();
    assert.match(c.location.href, /\/login\/kakao\?/, `로그인 시작 주소가 아니다 (${c.location.href})`);
    assert.ok(!/[?&]g=/.test(c.location.href), "로그인 시작에 짝 열쇠 요약이 실렸다 — 방침이 아직 설명하지 않는 값이다");
    assert.deepEqual(Object.keys(c.session), [], "로그인 시작이 탭 저장소에 무언가를 남겼다");
  }
  // 4. 돌아온 자리 — 아직 가입 안 함 · 첫 가입 쪽지를 받음은 각각 다른 말을 하고, 로그인 표시를 안 세운다.
  for (const [hash, msg] of [["#login=signup_required&via=kakao&n=nonce-fixed", "아직 가입하지 않으셨어요"],
                             ["#login=signup", "가입 첫 단계를 받았어요"]]) {
    const c = await openApp({ loc: { hash } });
    assert.ok(hasText(c, msg), `${hash} 를 사용자 말로 옮기지 않는다`);
    assert.ok(!c.TOASTS.some((x) => x.includes("실패")), `${hash} 를 「실패」라고 말한다`);
    assert.equal(c.store["shh-via"], undefined, `${hash} 인데 로그인 표시를 세웠다`);
  }
  // 5. 네이버 갈래(/exchange) — 첫 가입 쪽지 답(`signup:true`)을 로그인 성공으로 읽지 않는다.
  {
    const c = loadClient({ store: { "shh-nonce": "nonce-fixed" }, loc: { search: "?code=c1&state=s1" },
      routes: async (m, p) => (p.startsWith("/exchange/") ? { status: 200, body: { ok: true, signup: true } } : routes(m, p)) });
    for (const fn of c.HOOKS.ready) await fn();
    await settle();
    assert.ok(hasText(c, "가입 첫 단계를 받았어요"), "첫 가입 쪽지 답을 사용자 말로 옮기지 않는다");
    assert.equal(c.store["shh-via"], undefined, "첫 가입 쪽지 답을 로그인 성공으로 읽었다");
  }
  // 6. 로그인 화면에서 가입 쪽으로 돌아가는 길은 「준비 중」으로 남는다.
  {
    const c = await openApp();
    btn(c, "이미 계정이 있어요 — 로그인").click();
    await settle();
    assert.ok(btn(c, "처음 오셨나요? 가입 준비 중"), "로그인 화면에서 가입 안내로 못 돌아간다");
  }
});

// ══ 계정 서버가 닫혀 있을 때의 로그인 표시 (2026-08-23) ═══════════════════
//
// 재현: 폐쇄 베타 준비 상태의 라이브(`EDGE_GUARD`·`LEDGER` 없음)에서 계정 라우트는 **503** 이고
// `/api/health` 는 `providers: []` 인데, 브라우저에 옛 `shh-via=kakao` 가 남아 있으면
// 마이 화면이 **「카카오 계정」**이라고 말하고 친구·초대 동작까지 그대로 그렸다.
// 서버가 막으므로 데이터가 새지는 않지만, **계정 상태를 거짓으로 표시**하는 결함이다.
//
// 규칙 세 갈래를 갈라 잰다:
//   401  — 세션이 죽었다. 로그인 표시를 **지운다**(기존 동작).
//   503·네트워크 실패·readiness false — 서버를 **모르는** 상태다. 표시를 **지우지 않고**,
//          계정처럼 단정하지도 않는다. 계정 동작만 숨기고 점검 안내를 낸다.
//   확인됨 — 서버가 실제로 대답했다. 정상 계정 화면.
// ⚠️ 503 에서 `shh-via` 를 지우면 서버가 돌아왔을 때 사용자가 **이유 없이 로그아웃된 것처럼**
//    보이고, 다시 로그인시키려 해도 그 자리에서는 로그인도 503 이다. 그래서 보존한다.
const DOWN = "계정 기능을 점검 중이에요";
const myBox = (c) => c.document.getElementById("mypage");
const friBox = (c) => c.document.getElementById("friends");
const routes503 = (m, p) => {
  if (p === "/health") return { status: 200, body: { ok: true, build: CLIENT_BUILD, ready: false, signupReady: false, providers: [] } };
  return { status: 503, body: { error: "계정 기능이 아직 열리지 않았어요", mode: "unknown" } };
};

// 1. 옛 로그인 표시 + 계정 서버 닫힘 → 「카카오 계정」이라고 말하지 않는다
await T("stale 로그인 표시 + 503: 계정으로 단정하지 않는다", async () => {
  const c = await boot({ routes: routes503 });
  const txt = allText(myBox(c));
  assert.ok(!txt.includes("카카오"), "계정 서버가 닫혔는데 「카카오 계정」이라고 말한다");
  assert.ok(txt.includes(DOWN), "점검 안내를 안 보여준다");
});

// 2. 같은 상태에서 계정 동작(친구·초대·회전·계정 변경)을 그리지 않는다
await T("stale 로그인 표시 + 503: 계정 동작을 숨긴다", async () => {
  const c = await boot({ routes: routes503 });
  const txt = allText(myBox(c)) + " | " + allText(friBox(c));
  for (const label of ["친구 초대 링크 보내기", "새 링크 만들기", "계정"])
    assert.ok(!walk(myBox(c)).concat(walk(friBox(c))).some((e) => e._text === label),
      `계정 서버가 닫혔는데 「${label}」 동작이 남아 있다`);
});

// 2b. 초대 링크 버튼은 **index.html 의 정적 버튼**이라 따로 숨겨야 한다
//     ⚠️ 이 검사는 실브라우저가 먼저 찾았다 — 위 2번은 `#mypage`·`#friends` 안만 봐서
//        `#share-btn`(다른 컨테이너)이 그대로 남아 있는 것을 놓쳤다(2026-08-23).
await T("stale 로그인 표시 + 503: 초대 링크 버튼을 숨긴다", async () => {
  const c = await boot({ routes: routes503 });
  assert.equal(c.document.getElementById("share-btn").hidden, true,
    "계정 서버가 닫혔는데 초대 링크 버튼이 그대로 보인다 — 누르면 회전(쓰기)이 503 이다");
});

// 2c. 서버가 돌아오면 다시 보인다 (숨김이 영구가 아니다)
await T("서버 확인 성공: 초대 링크 버튼이 보인다", async () => {
  const c = await boot();
  assert.notEqual(c.document.getElementById("share-btn").hidden, true,
    "정상 응답인데 초대 링크 버튼이 숨겨져 있다");
});

// 3. 503 은 로그인 표시를 **보존**한다 (401 과 다르다)
await T("503 은 shh-via 를 지우지 않는다", async () => {
  const store = LOGGED_IN();
  const c = await boot({ store, routes: routes503 });
  assert.equal(store["shh-via"], "kakao", "503 인데 로그인 표시를 지웠다 — 이유 없는 로그아웃으로 보인다");
});

// 4. 401 은 기존대로 로그인 표시를 지운다
await T("401 은 shh-via 를 지운다", async () => {
  const store = LOGGED_IN();
  const c = await boot({ store, routes: (m, p) =>
    p === "/health" ? { status: 200, body: { ok: true, build: CLIENT_BUILD, ready: true, signupReady: true, providers: ["kakao"] } }
                    : { status: 401, body: {} } });
  assert.equal(store["shh-via"], undefined, "401 인데 로그인 표시가 남았다");
});

// 5. 서버가 실제로 확인해 주면 정상 계정 화면이다 (되돌아올 수 있다)
await T("서버 확인 성공 → 계정 화면 복구", async () => {
  const c = await boot();                       // defaultRoutes = 200
  const txt = allText(myBox(c));
  assert.ok(txt.includes("카카오"), "정상 응답인데 계정 화면이 안 나온다");
  assert.ok(!txt.includes(DOWN), "정상 응답인데 점검 안내가 남아 있다");
});

// 6. **같은 실행 중** 친구 데이터를 이미 받은 뒤 503 이 나면 그 동작이 남지 않는다
await T("친구 데이터 적재 후 503: 이전 친구·초대 동작이 남지 않는다", async () => {
  let down = false;
  const c = await boot({ routes: (m, p) => {
    if (p === "/health") return down
      ? { status: 200, body: { ok: true, build: CLIENT_BUILD, ready: false, signupReady: false, providers: [] } }
      : { status: 200, body: { ok: true, build: CLIENT_BUILD, ready: true, signupReady: true, providers: ["kakao"] } };
    if (down) return { status: 503, body: { error: "계정 기능이 아직 열리지 않았어요" } };
    if (p === "/book" && m === "GET") return { status: 200, body: structuredClone(BOOK_OK) };
    if (p === "/friends" && m === "GET") return { status: 200, body: structuredClone(FRIENDS_OK) };
    return { status: 200, body: { ok: true } };
  } });
  // 친구 화면을 한 번 열어 목록을 메모리에 올린다
  const box = openFriends(c);
  await tick(12);
  assert.ok(allText(box).includes("친구1"), "사전 조건 실패 — 친구 목록이 안 실렸다");
  down = true;
  // ⚠️ **손에 든 목록이 있으면 친구 화면은 서버를 다시 치지 않는다.** 그래서 503 을 알게 되는
  //    계기를 실제 흐름 그대로 만든다 — 단어장 화면으로 돌아가면 배지 새로고침이 서버를 친다.
  c.HOOKS.screenShown?.("book");
  await tick(12);
  c.segs[1].click();            // 같은 실행 안에서 친구 화면을 다시 그린다
  await tick(12);
  const txt = allText(friBox(c));
  assert.ok(!txt.includes("친구1"), "503 뒤에도 앞서 받은 친구 목록이 화면에 남아 있다");
  assert.ok(txt.includes(DOWN), "503 뒤에 점검 안내가 없다");
});

await T("홈에 있는 동안 계정 상태가 바뀌어도 단어장 칸이 켜지지 않는다", async () => {
  const c = loadClient({ store: {}, routes: routes503 });
  const wordbook = c.document.getElementById("wordbook");
  c.HOOKS.screenShown("home");
  wordbook.hidden = true;
  for (const fn of c.HOOKS.ready) await fn();
  await tick(12);
  assert.equal(wordbook.hidden, true, "홈인데 단어장 칸이 켜졌다 — 두 화면이 한 자리를 나눠 갖는다");
  assert.equal(c.document.getElementById("share-btn").hidden, true, "홈에 있는 동안 초대 단추가 안 잠겼다");
  c.HOOKS.screenShown("book");
  assert.equal(wordbook.hidden, false, "단어장을 열었는데 단어장 칸이 안 보인다");
});

// 7. readiness 가 false 면 가입·로그인 **시작 API 를 부르지 않는다**
await T("readiness false: 가입·로그인 시작 API 를 부르지 않는다", async () => {
  const c = await boot({ store: {}, routes: routes503 });
  const started = c.calls.filter((x) => x.path.startsWith("/signup/start") || x.path.startsWith("/login/"));
  assert.equal(started.length, 0, `readiness false 인데 시작 API 를 ${started.length}번 불렀다`);
});


// ══ readiness 계약 (2026-08-23) — `/api/health` 의 `ready` 를 버리지 않는다 ══
//
// 재현: `apiHealth()` 가 서버 응답에서 `providers`·`signupReady`·`turnstileSiteKey` 만 꺼내고
// **`ready` 를 버렸다.** 그런데 판정하는 쪽(js/auth.js 의 boot)은 `h.ready === false` 를 읽는다 —
// 없는 필드라 언제나 `undefined` 고, `undefined === false` 는 거짓이라 **계정 상태가 늘 "ok"** 였다.
// 라이브(`/api/health` → `{"ok":true,"ready":false,"providers":[]}`)에서 화면이 계정 기능을
// 열어 둔 것으로 판정한다는 뜻이다.
//
// ⛔ **위 「계정 서버 닫힘」 검사들이 이걸 못 잡은 이유**: 기본 store 가 `LOGGED_IN()` 이라
//    boot 뒤 `sync()` 가 `/book` 을 부르고, 그 **503 응답**이 `request()` 안에서 우연히
//    accountState 를 down 으로 바꿔 줬다. 즉 재던 것은 `ready` 계약이 아니라 **뒤이은 503** 이다.
//    그래서 여기서는 그 우연을 두 가지로 차단한다:
//      · 빈 store — 계정 요청 자체가 나가지 않는다
//      · 계정 라우트를 **끊김(throw)** 으로 — `request()` 는 일시적 끊김에 accountState 를
//        건드리지 않으므로(의도된 동작), 판정의 근거가 `/health` 하나만 남는다
const ACCOUNT_PATHS = ["/book", "/friends", "/me", "/session", "/signup/start", "/login/"];
const accountCalls = (c) => c.calls.filter((x) => ACCOUNT_PATHS.some((p) => x.path.startsWith(p)));
const healthOnly = (resp) => (m, p) => (p === "/health" ? resp : { throw: true });
const H = (body) => ({ status: 200, body });

// 1. 빈 store + `ready:false` → 계정 기능을 열지 않는다. 계정 요청도 안 나간다.
await T("readiness false(빈 store): 계정 기능을 열지 않고 계정 요청도 없다", async () => {
  const c = await boot({ store: {}, routes: healthOnly(H({ ok: true, build: CLIENT_BUILD, ready: false, providers: [] })) });
  assert.equal(c.document.getElementById("share-btn").hidden, true,
    "health 가 ready:false 인데 계정 기능을 연 상태로 판정했다 — `ready` 를 버렸다");
  assert.deepEqual(accountCalls(c).map((x) => x.path), [],
    "ready:false 인데 계정 API 를 불렀다");
  assert.ok(!allText(c.document.getElementById("mypage")).includes("계정"),
    "ready:false 인데 화면이 사용자를 계정 보유자로 단정한다");
});

// 2~6. 계약을 못 지키는 응답은 전부 fail-closed 다. **모르면 여는 쪽으로 떨어지지 않는다.**
//
// ⚠️ **로그인 표시가 있는 store 로 잰다.** 빈 store 로 재면 `share-btn` 이 `!authToken()`
//    때문에 어차피 숨겨져서 **또 우연히 통과한다** — 이 검사가 닫으려는 결함과 똑같은 무늬다.
//    (실제로 그렇게 썼다가 돌연변이 M24 가 살아남아서 잡혔다.)
//    계정 라우트는 **끊김**이라 `request()` 가 accountState 를 안 건드린다 → 판정 근거는
//    `/health` 하나뿐이다.
const failClosed = async (label, resp) => {
  const c = await boot({ store: LOGGED_IN(), routes: healthOnly(resp) });
  assert.equal(c.document.getElementById("share-btn").hidden, true,
    `${label} 인데 초대 링크 버튼이 보인다 — 계약을 못 지킨 응답은 계정 기능을 여는 근거가 아니다`);
  const txt = allText(c.document.getElementById("mypage"));
  assert.ok(!txt.includes("카카오"), `${label} 인데 「카카오 계정」이라고 단정한다`);
  assert.ok(txt.includes(DOWN), `${label} 인데 점검 안내가 없다`);
};
for (const [label, body] of [
  ["ready 누락", { ok: true, providers: [] }],
  ["ready 가 문자열", { ok: true, build: CLIENT_BUILD, ready: "true", providers: [] }],
  ["ready 가 숫자 1", { ok: true, build: CLIENT_BUILD, ready: 1, providers: [] }],
  ["ready 가 null", { ok: true, build: CLIENT_BUILD, ready: null, providers: [] }],
  ["본문 ok:false", { ok: false, ready: true, providers: [] }],
  ["본문이 배열", []],
  ["providers 가 배열이 아님", { ok: true, build: CLIENT_BUILD, ready: true, providers: "kakao" }],
]) {
  await T(`readiness ${label}: fail-closed`, () => failClosed(label, H(body)));
}

// 못 물어본 경우도 같다(이미 `h.ok` 로 닫혀 있던 갈래 — 회귀 방지로 함께 고정한다).
for (const [label, resp] of [["500", { status: 500, body: {} }], ["네트워크 실패", { throw: true }],
                             ["시간 초과", { throwName: "TimeoutError" }],
                             ["JSON 이 아님", { status: 200, badJson: true }]]) {
  await T(`health ${label}: fail-closed`, () => failClosed(`health ${label}`, resp));
}

// 6-b. **계약을 못 지킨 응답의 `providers` 를 믿지 않는다.** 위 검사들은 「계정 UI 가 닫히나」만
//      재는데, 그것만으로는 `{ok:true, ready:"true", providers:["kakao"]}` 같은 응답이
//      **로그인 버튼을 그리는 길**을 못 본다 — `ready` 가 계약을 어긴 응답에서 꺼낸 목록이라
//      그 버튼이 실제로 되는지 아무도 모른다(눌러 봐야 안다). 「서버에 못 물어봤다」와 같은
//      갈래로 떨어져야 한다: 버튼을 안 그리고 이유를 말한다.
for (const [label, body] of [
  ["ready 누락", { ok: true, providers: ["kakao"] }],
  ["ready 가 문자열", { ok: true, build: CLIENT_BUILD, ready: "true", providers: ["kakao"] }],
  ["ready 가 숫자 1", { ok: true, build: CLIENT_BUILD, ready: 1, providers: ["kakao"] }],
  ["ready 가 null", { ok: true, build: CLIENT_BUILD, ready: null, providers: ["kakao"] }],
  ["ready 가 객체", { ok: true, build: CLIENT_BUILD, ready: {}, providers: ["kakao"] }],
]) {
  await T(`readiness ${label}: 계약 위반 응답의 제공자로 로그인 버튼을 그리지 않는다`, async () => {
    const c = await boot({ store: {}, routes: healthOnly(H(body)) });
    const box = c.document.getElementById("mypage");
    assert.ok(!findText(box, "카카오로 로그인"),
      `${label} 인데 계약을 어긴 응답의 providers 로 로그인 버튼을 그렸다`);
    assert.ok(allText(box).includes("연결할 수 없어"),
      `${label} 을 「서버에 못 물어봤다」와 같은 갈래로 다루지 않는다`);
  });
}

// 7. `ready:true` 는 정상이다 — fail-closed 가 **영구 hidden** 이 되면 안 된다.
//    ⚠️ 로그인 표시가 **있는** store 로 잰다. 초대 링크 버튼은 계정 동작이라 `ready:true` 만으로는
//       안 열린다(로그인한 적 없는 사람에게 보이면 그것도 「되는 척하는 버튼」이다).
await T("readiness true: 계정 UI 를 연다", async () => {
  const c = await boot({ store: LOGGED_IN(), routes: healthOnly(H({ ok: true, build: CLIENT_BUILD, ready: true, providers: ["kakao"] })) });
  assert.notEqual(c.document.getElementById("share-btn").hidden, true,
    "ready:true 인데 계정 기능이 닫힌 채로 남았다");
});

// 8. stale 로그인 표시 + `ready:false` — **뒤이은 503 없이도** 계정으로 단정하지 않는다.
//    (계정 라우트는 끊김이다. `request()` 는 끊김에 accountState 를 안 건드리므로
//     판정 근거가 `/health` 하나뿐인 상태를 만든다.)
await T("stale 표시 + readiness false(503 없이): 계정으로 단정하지 않는다", async () => {
  const store = LOGGED_IN();
  const c = await boot({ store, routes: healthOnly(H({ ok: true, build: CLIENT_BUILD, ready: false, providers: [] })) });
  const txt = allText(c.document.getElementById("mypage"));
  assert.ok(!txt.includes("카카오"), "ready:false 인데 「카카오 계정」이라고 말한다");
  assert.ok(txt.includes(DOWN), "ready:false 인데 점검 안내가 없다");
  assert.equal(store["shh-via"], "kakao", "readiness false 가 로그인 표시를 지웠다 — 401 이 아니다");
  assert.equal(c.document.getElementById("share-btn").hidden, true,
    "ready:false 인데 초대 링크 버튼이 보인다");
});

// 9. down 으로 시작해 401 이 와도 옛 친구·초대 데이터가 화면에 되살아나지 않는다.
//    ⚠️ 이 검사는 **재현되지 않은 것을 확인하는 자리**다 — 결함이 없으면 그대로 통과한다.
await T("down → 401: 옛 친구·초대 데이터가 되살아나지 않는다", async () => {
  let ready = false, code = 503;
  const store = LOGGED_IN();
  const c = await boot({ store, routes: (m, p) => {
    if (p === "/health") return H({ ok: true, ready, providers: ready ? ["kakao"] : [] });
    if (code === 200 && p === "/friends" && m === "GET") return { status: 200, body: structuredClone(FRIENDS_OK) };
    return { status: code, body: {} };
  } });
  // 서버가 돌아와 친구 목록을 한 번 싣는다
  ready = true; code = 200;
  c.HOOKS.screenShown?.("book");
  await tick(12);
  openFriends(c);
  await tick(12);
  assert.ok(allText(friBox(c)).includes("친구1"), "사전 조건 실패 — 친구 목록이 안 실렸다");
  // 세션이 죽는다
  code = 401;
  c.HOOKS.screenShown?.("book");
  await tick(12);
  c.segs[1].click();
  await tick(12);
  const txt = allText(friBox(c));
  assert.ok(!txt.includes("친구1"), "401 뒤에도 앞서 받은 친구 목록이 화면에 남아 있다");
  assert.equal(store["shh-via"], undefined, "401 인데 로그인 표시가 남았다");
  assert.equal(c.document.getElementById("share-btn").hidden, true,
    "401 로 로그아웃됐는데 초대 링크 버튼이 보인다");
});

// ══ T84(화면). 초대 코드는 **명시적 POST 로만** 만들어진다 ══════════════
//
// 서버가 이제 `GET /friends` 에 `code: null` 을 준다(위협 68). 화면이 그걸 문자열로
// 단정하고 있으면 목록 전체가 「불러오지 못했어요」로 죽는다 — 실제로 그 모양 검증이 있다.
{
  const NO_CODE = { code: null, friends: [], in: [], out: [] };

  await T("코드가 없어도 친구 목록은 정상적으로 그려진다", async () => {
    const c = await boot({ routes: (m, p) =>
      (m === "GET" && p === "/friends" ? { status: 200, body: structuredClone(NO_CODE) } : defaultRoutes(m, p)) });
    const box = openFriends(c);
    await tick(12);
    const txt = allText(box);
    assert.ok(!txt.includes("불러오지 못했어요"),
      `code: null 을 목록 실패로 읽었다: ${txt.slice(0, 120)}`);
    assert.ok(txt.includes("아직 친구가 없어요"), "빈 목록 안내가 안 나온다");
    assert.equal(c.store["shh-invite"], undefined,
      "코드가 없는데 저장소에 무언가 적혔다");
  });

  await T("초대 링크를 요청하면 명시적 POST 로 코드를 만든다", async () => {
    const c = await boot({ routes: (m, p) =>
      (m === "GET" && p === "/friends" ? { status: 200, body: structuredClone(NO_CODE) }
       : m === "POST" && p === "/friends/code/ensure" ? { status: 200, body: { code: "made0001" } }
       : defaultRoutes(m, p)) });
    openFriends(c); await tick(12);
    const link = await c.HOOKS.inviteLink();
    assert.ok(link.endsWith("#f=made0001"), `초대 링크가 안 만들어졌다: ${link}`);
    assert.equal(c.calls.filter((x) => x.method === "POST" && x.path === "/friends/code/ensure").length, 1,
      "생성 POST 가 한 번이 아니다");
    // **회전은 절대 안 부른다** — 그건 남에게 보낸 링크를 죽이는 행위다.
    assert.equal(c.calls.filter((x) => x.path === "/friends/code").length, 0,
      "코드를 얻으려고 회전을 불렀다 — 이미 보낸 링크가 죽는다");
    assert.equal(c.store["shh-invite"], "made0001", "만든 코드가 저장소에 안 남았다");
  });

  await T("이미 코드가 있으면 생성 POST 를 다시 보내지 않는다", async () => {
    const c = await boot();          // 기본 픽스처의 code 는 invite000
    openFriends(c); await tick(12);
    const link = await c.HOOKS.inviteLink();
    assert.ok(link.endsWith("#f=invite000"), `있는 코드를 안 썼다: ${link}`);
    assert.equal(c.calls.filter((x) => x.path === "/friends/code/ensure").length, 0,
      "코드가 있는데도 생성 POST 를 보냈다");
  });

  await T("생성이 실패하면 이유를 말하고 다시 시도할 수 있다", async () => {
    let fail = true;
    const c = await boot({ routes: (m, p) =>
      (m === "GET" && p === "/friends" ? { status: 200, body: structuredClone(NO_CODE) }
       : m === "POST" && p === "/friends/code/ensure"
         ? (fail ? { status: 503, body: {} } : { status: 200, body: { code: "later001" } })
       : defaultRoutes(m, p)) });
    openFriends(c); await tick(12);
    assert.equal(await c.HOOKS.inviteLink(), "", "실패했는데 링크를 만들어 줬다");
    assert.ok(c.TOASTS.length, "실패했는데 아무 말도 안 한다");
    assert.equal(c.store["shh-invite"], undefined, "실패했는데 코드가 저장됐다");
    fail = false;
    const link = await c.HOOKS.inviteLink();
    assert.ok(link.endsWith("#f=later001"), `재시도가 안 된다: ${link}`);
  });
}

// ══ T85. 실패한 세션 폐기는 **영속 재시도**된다 ═════════════════════════
//
// 고치기 전(재현): `apiLogoutRaw()` 가 timeout·네트워크 오류를 통째로 삼키고,
// 주석만 「못 끊은 세션은 다음 실행에서 다시 시도된다」고 적혀 있었다 —
// **그 다음 실행이 없었다.** 영속 표식도 boot 재시도도 코드에 존재하지 않았다.
// 그동안 쿠키는 이미 심어져 있으므로, 화면은 로그아웃인데 **서버 세션은 만료일까지 산다.**
{
  const MISMATCH = { hash: "#login=ok&via=kakao&n=남이-보낸-값" };
  const PENDING = "shh-revoke";     // 표식 키. boolean 하나 이상은 안 적는다
  const mismatchBoot = (routes, store = {}) =>
    boot({ store: { "shh-nonce": "내가-적어둔-값", ...store }, loc: MISMATCH, routes });
  const del = (resp) => (m, p) => (m === "DELETE" && p === "/session" ? resp : defaultRoutes(m, p));

  // ── a. **못 끊으면 표식이 남는다.** timeout · 네트워크 · 503 · 500 전부.
  // ⚠️ **403·429 를 반드시 포함한다**(2026-08-25 · 돌연변이 M38 생존). 넷만 재면
  //    `REVOKED = (status) => status < 500` 이라는 변이가 살아남는다 — 그 배포는 Origin 검사에
  //    막힌 요청(403)과 한도에 걸린 요청(429)을 「끊었다」로 치고, 그 세션은 영영 남는다.
  //    서버가 세션을 만지지도 않은 응답을 성공으로 세지 않는다.
  for (const [label, resp] of [["시간 초과", { throwName: "TimeoutError" }],
                               ["네트워크 끊김", { throw: true }],
                               ["403(서버가 세션을 만지지도 않았다)", { status: 403, body: {} }],
                               ["429(한도)", { status: 429, body: {} }],
                               ["503", { status: 503, body: {} }],
                               ["500", { status: 500, body: {} }]]) {
    await T(`세션 폐기 ${label} — 재시도 표식이 남는다`, async () => {
      const c = await mismatchBoot(del(resp));
      assert.ok(c.store[PENDING], `${label} 인데 표식이 없다 — 다음 실행이 재시도할 근거가 없다`);
      assert.equal(c.store["shh-via"], undefined, "표식과 무관하게 로그인 표시는 서면 안 된다");
      // 표식에 **개인정보를 담지 않는다.**
      assert.ok(!/[0-9a-f]{16}|kakao:|shh_s/.test(c.store[PENDING]),
        `표식에 개인정보처럼 보이는 값이 들어갔다: ${c.store[PENDING]}`);
    });
  }

  // ── b. **끝난 상태면 표식을 지운다.** 2xx 와 401(이미 세션이 없다) 둘 다 terminal 이다.
  for (const [label, resp] of [["2xx", { status: 200, body: { ok: true } }],
                               ["401(이미 세션 없음)", { status: 401, body: {} }]]) {
    await T(`세션 폐기 ${label} — 표식을 남기지 않는다`, async () => {
      const c = await mismatchBoot(del(resp));
      assert.equal(c.store[PENDING], undefined, `${label} 인데 표식이 남았다 — 영원히 재시도한다`);
    });
  }

  // ── c. ★ **다음 실행이 실제로 다시 보낸다.** 여기가 옛 주석이 거짓말이던 자리다.
  await T("표식이 있으면 다음 앱 실행이 세션 폐기를 다시 보낸다", async () => {
    const first = await mismatchBoot(del({ throwName: "TimeoutError" }));
    assert.ok(first.store[PENDING], "사전 조건 실패 — 표식이 없다");
    // 같은 store 로 앱을 다시 띄운다(= 새로고침). 로그인 왕복 주소는 이제 없다.
    const second = await boot({ store: first.store, routes: del({ status: 200, body: { ok: true } }) });
    assert.equal(second.calls.filter((x) => x.method === "DELETE" && x.path === "/session").length, 1,
      "표식이 있는데 다시 시도하지 않았다 — 「다음 실행에서 재시도」가 주석뿐이다");
    assert.equal(second.store[PENDING], undefined, "성공했는데 표식이 남았다");
  });

  await T("재시도가 또 실패하면 표식을 유지한다", async () => {
    const first = await mismatchBoot(del({ throwName: "TimeoutError" }));
    const second = await boot({ store: first.store, routes: del({ status: 503, body: {} }) });
    assert.ok(second.store[PENDING], "재시도가 실패했는데 표식을 지웠다 — 세션이 영영 남는다");
  });

  // ── d. **재시도가 앱 초기화를 붙잡지 않는다.** 표식이 있어도 화면은 제때 뜬다.
  await T("표식이 있어도 앱 초기화가 멈추지 않는다", async () => {
    const store = { [PENDING]: "1" };
    const done = await Promise.race([
      boot({ store, routes: del({ throwName: "TimeoutError" }) }),
      sleep(3000).then(() => null),
    ]);
    assert.ok(done, "재시도 때문에 앱 초기화가 영원히 멈췄다");
  });

  // ── e. ★ **낡은 표식이 새 정상 세션을 끊지 않는다.** 여기가 가장 위험한 오작동이다 —
  //   재시도가 로그인 뒤에 돌면 방금 만든 좋은 세션을 지운다.
  await T("낡은 표식이 새로 만든 정상 로그인 세션을 끊지 않는다", async () => {
    const c = await boot({
      store: { [PENDING]: "1", "shh-nonce": "n1" },
      loc: { hash: "#login=ok&via=kakao&n=n1" },     // 이번엔 **맞는** nonce 다
      routes: del({ status: 200, body: { ok: true } }),
    });
    assert.equal(c.store["shh-via"], "kakao", "정상 로그인인데 표시가 안 섰다");
    assert.equal(c.store[PENDING], undefined, "로그인에 성공했는데 폐기 표식이 남았다");
    // ⚠️ **한 건도 나가면 안 된다**(2026-08-25 · 돌연변이 M40 생존). 처음에는 「`/health`
    //    뒤에 없으면 된다」로 쟀는데, 재시도를 로그인 처리 **바로 뒤**로 옮기는 변이가 그
    //    조건을 그대로 통과했다 — 그 자리에서 나가는 DELETE 는 **방금 심어진 좋은 쿠키**로
    //    나가므로 정확히 우리가 막으려던 그 오작동이다. 위치가 아니라 **유무**로 잰다.
    const dels = c.calls.filter((x) => x.method === "DELETE" && x.path === "/session");
    assert.equal(dels.length, 0,
      `정상 로그인 왕복에서 세션 폐기가 나갔다(${dels.length}건) — 방금 만든 세션을 끊는다`);
  });

  // ── f. 재시도는 **한 실행에 한 번**이다. 무한 반복·중복 요청이 없다.
  await T("재시도는 한 실행에 한 번만 나간다", async () => {
    const c = await boot({ store: { [PENDING]: "1" }, routes: del({ status: 503, body: {} }) });
    await tick(20);
    assert.equal(c.calls.filter((x) => x.method === "DELETE" && x.path === "/session").length, 1,
      "한 실행에서 폐기를 여러 번 보냈다");
  });
}

// ══ T86. **불완전한 OAuth 주소가 세션 폐기 재시도를 막지 못한다** ══════════
//
// 고치기 전(재현 · 위협 70): 「OAuth 복귀인가」와 「OAuth 결과를 소비했나」가 **서로 다른
// 느슨한 조건**이었다.
//   판정: /[#&]login=/ · `has("code") && has("state")`   ← 값이 비어도 참
//   소비: /[#&]login=([^&]+)/ · `!code || !state → false` ← 값이 비면 **주소를 안 지운다**
// 그래서 `#login=` · `?code=&state=` · `?code=x&state=` · `?code=&state=x` 는
// 「복귀다」로 읽혀 재시도를 건너뛰는데, 아무도 그 주소를 지우지 않는다 —
// **새로고침할 때마다 같은 일이 반복돼 폐기 재시도가 영구히 억제된다.**
// 그동안 서버 세션은 만료일까지 산다(위협 69 가 닫으려던 바로 그 상태다).
{
  const PENDING = "shh-revoke";
  const del = (resp) => (m, p) => (m === "DELETE" && p === "/session" ? resp : defaultRoutes(m, p));
  const OK = del({ status: 200, body: { ok: true } });
  const dels = (c) => c.calls.filter((x) => x.method === "DELETE" && x.path === "/session").length;

  // ── a. ★ 불완전한 OAuth 파라미터는 **재시도를 억제하지 못하고 주소에서 사라진다.**
  for (const [label, loc] of [
    ["#login= (값 없음)", { hash: "#login=" }],
    ["?code=&state= (둘 다 빈 값)", { search: "?code=&state=" }],
    ["?code=x&state= (state 빈 값)", { search: "?code=x&state=" }],
    ["?code=&state=x (code 빈 값)", { search: "?code=&state=x" }],
    ["#login=&via=kakao", { hash: "#login=&via=kakao" }],
    ["?code=&state=&extra=1", { search: "?code=&state=&extra=1" }],
  ]) {
    await T(`불완전한 OAuth 주소 ${label} — 폐기 재시도를 막지 않는다`, async () => {
      const c = await boot({ store: { [PENDING]: "1" }, loc, routes: OK });
      assert.equal(dels(c), 1,
        `${label} 가 폐기 재시도를 삼켰다 — 새로고침해도 매번 삼켜서 세션이 영원히 남는다`);
      assert.equal(c.store[PENDING], undefined, "폐기에 성공했는데 표식이 남았다");
    });

    await T(`불완전한 OAuth 주소 ${label} — 주소에서 제거된다`, async () => {
      const c = await boot({ store: {}, loc, routes: defaultRoutes });
      assert.ok(!/[#&]login=/.test(c.location.hash),
        `login= 이 주소에 남았다: ${c.location.hash} — 다음 실행도 같은 오판을 반복한다`);
      const q = new URLSearchParams(c.location.search);
      assert.ok(!q.has("code") && !q.has("state"),
        `code/state 가 주소에 남았다: ${c.location.search}`);
    });

    await T(`불완전한 OAuth 주소 ${label} — 로그인 표시를 세우지 않는다`, async () => {
      const c = await boot({ store: {}, loc, routes: defaultRoutes });
      assert.equal(c.store["shh-via"], undefined, "불완전한 값으로 로그인 표시가 섰다");
    });
  }

  // ── b. **정상 복귀는 그대로다.** 새 세션을 끊으면 안 된다(양쪽 제공자 모두).
  await T("정상 카카오 복귀 — 새 세션을 끊지 않고 표식을 지운다", async () => {
    const c = await boot({
      store: { [PENDING]: "1", "shh-nonce": "n1" },
      loc: { hash: "#login=ok&via=kakao&n=n1" }, routes: OK,
    });
    assert.equal(c.store["shh-via"], "kakao", "정상 로그인인데 표시가 안 섰다");
    assert.equal(dels(c), 0, "정상 로그인 복귀에서 세션 폐기가 나갔다 — 방금 만든 세션을 끊는다");
    assert.equal(c.store[PENDING], undefined, "로그인 성공인데 표식이 남았다");
  });

  await T("정상 네이버 복귀 — 새 세션을 끊지 않고 표식을 지운다", async () => {
    const c = await boot({
      store: { [PENDING]: "1", "shh-nonce": "n2" },
      loc: { search: "?code=abc&state=xyz" },
      routes: (m, p) => (p.startsWith("/exchange/naver")
        ? { status: 200, body: { ok: true, n: "n2" } }
        : OK(m, p)),
    });
    assert.equal(c.store["shh-via"], "naver", "정상 네이버 로그인인데 표시가 안 섰다");
    assert.equal(dels(c), 0, "정상 네이버 복귀에서 세션 폐기가 나갔다");
    assert.equal(c.store[PENDING], undefined, "로그인 성공인데 표식이 남았다");
  });

  // ── c. **새 세션이 서지 않은 복귀**(취소·가입 필요·약관 만료)는 표식을 그대로 둔다.
  //   그 자리에서 끊으면 안 된다 — 서버가 쿠키를 심었는지 아닌지 앱이 모른다.
  //   다음 평범한 실행이 정상적으로 끊는다.
  for (const [label, loc] of [
    ["취소", { hash: "#login=denied" }],
    ["가입 필요", { hash: "#login=signup_required" }],
    ["약관 만료", { hash: "#login=stale" }],
    ["실패", { hash: "#login=nope" }],
  ]) {
    // 서버는 `#login=ok` 와 네이버 code 교환 성공에서만 세션을 만든다(`newSession` +
    // `setCookie` 가 그 두 자리뿐이다). 그러니 이 갈래에는 **끊을 새 세션이 없고**,
    // 미룰 이유도 없다 — 그 자리에서 옛 세션을 끊는다.
    await T(`복귀 ${label} — 새 세션이 없으므로 그 자리에서 옛 세션을 끊는다`, async () => {
      const c = await boot({ store: { [PENDING]: "1" }, loc, routes: OK });
      assert.equal(dels(c), 1, `${label} 복귀가 폐기 재시도를 미뤘다 — 미룰 새 세션이 없는 갈래다`);
      assert.equal(c.store[PENDING], undefined, "끊는 데 성공했는데 표식이 남았다");
      assert.equal(c.store["shh-via"], undefined, "실패 복귀인데 로그인 표시가 섰다");
    });

    await T(`복귀 ${label} — 재시도가 실패하면 표식이 다음 실행으로 넘어간다`, async () => {
      const first = await boot({ store: { [PENDING]: "1" }, loc, routes: del({ status: 503, body: {} }) });
      assert.ok(first.store[PENDING], `${label} 재시도가 실패했는데 표식을 지웠다`);
      const second = await boot({ store: first.store, routes: OK });
      assert.equal(dels(second), 1, "다음 실행이 재시도하지 않았다");
      assert.equal(second.store[PENDING], undefined, "재시도에 성공했는데 표식이 남았다");
    });
  }

  // ── d. **nonce 불일치**는 그 자리에서 끊는다(쿠키가 이미 심어졌다).
  await T("nonce 불일치 — 그 자리에서 세션을 끊는다", async () => {
    const c = await boot({
      store: { "shh-nonce": "mine" },
      loc: { hash: "#login=ok&via=kakao&n=남의값" }, routes: OK,
    });
    assert.equal(dels(c), 1, "쿠키가 심어졌는데 끊지 않았다");
    assert.equal(c.store["shh-via"], undefined, "불일치인데 로그인 표시가 섰다");
    assert.equal(c.store[PENDING], undefined, "끊는 데 성공했는데 표식이 남았다");
  });

  // ── e. **online 재시도**: 오프라인에서 실패한 폐기는 연결이 돌아오면 다시 나간다.
  await T("offline → online 이면 폐기를 한 번 더 시도한다", async () => {
    const c = await boot({ store: { [PENDING]: "1" }, routes: del({ throw: true }) });
    assert.equal(dels(c), 1, "부팅 시도가 없었다");
    assert.ok(c.store[PENDING], "실패했는데 표식이 사라졌다");
    c.setRoutes(OK);
    c.fireOnline();
    await tick(20);
    assert.equal(dels(c), 2, "연결이 돌아왔는데 재시도하지 않았다");
    assert.equal(c.store[PENDING], undefined, "재시도에 성공했는데 표식이 남았다");
  });

  await T("online 이 여러 번 나도 폐기 요청은 겹치지 않는다 (single-flight)", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const c = await boot({
      store: { [PENDING]: "1" },
      routes: (m, p) => (m === "DELETE" && p === "/session"
        ? { status: 503, body: {} } : defaultRoutes(m, p)),
    });
    assert.equal(dels(c), 1, "부팅 시도가 없었다");
    // 답이 느린 상태에서 online 을 연달아 때린다.
    c.setRoutes(async (m, p) => (m === "DELETE" && p === "/session"
      ? (await gate, { status: 200, body: { ok: true } }) : defaultRoutes(m, p)));
    c.fireOnline(); c.fireOnline(); c.fireOnline();
    await tick(20);
    assert.equal(dels(c), 2, `online 세 번에 요청이 ${dels(c) - 1}건 나갔다 — 폭주한다`);
    release();
    await tick(20);
    assert.equal(c.store[PENDING], undefined, "성공했는데 표식이 남았다");
  });

  await T("표식이 없으면 online 이 나도 폐기를 보내지 않는다", async () => {
    const c = await boot({ store: {}, routes: OK });
    c.fireOnline(); c.fireOnline();
    await tick(20);
    assert.equal(dels(c), 0, "끊을 것이 없는데 폐기 요청이 나갔다");
  });

  // ── f. **정상 로그인 왕복 중에 online 이 나도 새 세션을 끊지 않는다.**
  await T("정상 로그인 복귀 중 online 이 나도 새 세션을 끊지 않는다", async () => {
    const c = await boot({
      store: { [PENDING]: "1", "shh-nonce": "n1" },
      loc: { hash: "#login=ok&via=kakao&n=n1" }, routes: OK,
    });
    c.fireOnline();
    await tick(20);
    assert.equal(dels(c), 0, "정상 로그인 뒤 online 재시도가 새 세션을 끊었다");
  });

  // ── f-2. ★ **왕복이 도는 도중에** online 이 떠도 새 세션을 끊지 않는다.
  //   f 는 왕복이 **끝난 뒤**를 재는데, 그때는 표식이 이미 지워져 있어 `oauthBusy` 자물쇠가
  //   없어도 통과한다 — 실제로 그 자물쇠를 지우는 변이가 f 를 그대로 통과했다(M-d 생존).
  //   위험한 창은 **code 교환이 날아가 있는 동안**이다: 서버는 곧 쿠키를 심을 참인데
  //   표식은 아직 남아 있어, 그 순간의 online 재시도가 방금 심어질 세션을 끊는다.
  await T("code 교환이 도는 도중 online 이 떠도 폐기를 보내지 않는다", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const c = loadClient({
      store: { [PENDING]: "1", "shh-nonce": "n3" },
      loc: { search: "?code=abc&state=xyz" },
      routes: async (m, p) => {
        if (p.startsWith("/exchange/naver")) { await gate; return { status: 200, body: { ok: true, n: "n3" } }; }
        return OK(m, p);
      },
    });
    // **await 하지 않는다** — 교환이 날아가 있는 그 창에서 online 을 때리기 위해서다.
    const booted = Promise.all(c.HOOKS.ready.map((fn) => fn()));
    await tick(10);
    assert.ok(c.store[PENDING], "사전 조건 실패 — 교환 중에 표식이 이미 없다");
    c.fireOnline(); c.fireOnline();
    await tick(10);
    assert.equal(dels(c), 0,
      `왕복 도중 online 재시도가 ${dels(c)}건 나갔다 — 서버가 막 심는 세션을 끊는다`);
    release();
    await booted; await tick(10);
    assert.equal(c.store["shh-via"], "naver", "정상 네이버 로그인인데 표시가 안 섰다");
    assert.equal(dels(c), 0, "왕복이 끝난 뒤 새 세션이 끊겼다");
    assert.equal(c.store[PENDING], undefined, "로그인 성공인데 표식이 남았다");
  });

  // ── g. online 재시도도 **앱 초기화를 붙잡지 않는다.**
  await T("online 재시도가 앱 초기화를 막지 않는다", async () => {
    const done = await Promise.race([
      boot({ store: { [PENDING]: "1" }, routes: del({ throwName: "TimeoutError" }) }),
      sleep(3000).then(() => null),
    ]);
    assert.ok(done, "재시도 때문에 앱 초기화가 멈췄다");
  });
}

// ══ T93 — 화면 세대와 서버 세대 대조 (2026-08-26) ═════════════════════════
//
// ⛔ 왜 생겼나: 설치형 PWA 는 **옛 화면 코드를 계속 돌린다.** 서비스워커 캐시 이름은 세대별로
//    갈리지만, 이미 떠 있는 탭이 옛 `auth.js`·`authApi.js` 로 새 서버의 계정 API 를 부르는 것은
//    막지 못한다. 그 조합이 실제 사고를 냈다(옛 `friends.js` 에 실패 분기가 없어 친구 화면이
//    영원히 로딩). 계정 경로는 특히 위험하다 — 옛 화면이 새 서버의 403·503 을 이해하지 못한다.
//
// ⚠️ **fail-closed 를 전수로 잰다.** 값이 다르거나·없거나·모양이 틀리면 전부 닫는 쪽이다.
//    「모르니 일단 열자」가 이 저장소가 여러 번 겪은 무늬다(위협 39·52·56 · readiness 계약).
{
  // ⚠️ **계정 라우트는 끊김으로 둔다**(기존 readiness 계약 검사와 같은 이유). 200 을 주면
  //    그 응답이 `setAccountState("ok")` 를 세워 **`/health` 판정을 덮어쓴다** — 그러면 이
  //    검사가 재려던 것(세대 대조로 닫히나)을 못 재고 우연히 통과한다.
  const hb = (body) => (m, p) => (p === "/health" ? { status: 200, body } : { throw: true });
  // 열려야 하는 쪽을 잴 때만 진짜 응답을 준다.
  const hbOpen = (body) => (m, p) => (p === "/health" ? { status: 200, body } : defaultRoutes(m, p));
  const OKB = { ok: true, ready: true, signupReady: true, providers: ["kakao", "naver"] };
  const STALE = "새 버전이 필요해요";

  // ── a. 같으면 정상이다. **막는 쪽만 재면 「영영 안 열리는」 회귀를 못 잡는다.**
  await T("T93-a 세대가 같으면 계정 UI 가 열린다", async () => {
    const c = await boot({ routes: hbOpen({ ...OKB, build: CLIENT_BUILD }) });
    const txt = allText(c.document.getElementById("mypage"));
    assert.ok(!txt.includes(STALE), "세대가 같은데 새 버전 안내를 낸다");
    assert.ok(txt.includes("카카오"), "세대가 같은데 계정 화면이 안 열린다");
    assert.equal(c.document.getElementById("share-btn").hidden, false,
      "세대가 같은데 계정 기능이 닫혀 있다");
  });

  // ── b. 다르면 **계정 UI 를 닫고 이유를 말한다.**
  await T("T93-b 세대가 다르면 계정 UI 를 닫고 새 버전을 안내한다", async () => {
    const c = await boot({ routes: hb({ ...OKB, build: "v11-deadbeefdead" }) });
    const txt = allText(c.document.getElementById("mypage"));
    assert.ok(txt.includes(STALE), "세대가 다른데 새 버전 안내가 없다");
    assert.ok(!txt.includes("카카오 계정"), "세대가 다른데 「카카오 계정」이라 단정한다");
    assert.equal(c.document.getElementById("share-btn").hidden, true,
      "세대가 다른데 초대 링크 버튼이 보인다");
    // 점검(503)과 **다른 말**을 해야 한다 — 기다릴 일과 다시 열 일은 사용자가 할 일이 다르다.
    assert.ok(!txt.includes("점검 중"), "세대 불일치를 「점검 중」이라 말한다 — 기다려도 안 열린다");
  });

  // ── c. 로그아웃 상태에서 **로그인 버튼을 안 그린다.**
  await T("T93-c 세대가 다르면 로그인 버튼을 안 그린다", async () => {
    const c = await boot({ store: {}, routes: hbOpen({ ...OKB, build: "v11-deadbeefdead" }) });
    const txt = allText(c.document.getElementById("mypage"));
    assert.ok(!/카카오로 로그인|네이버로 로그인/.test(txt),
      "세대가 다른데 로그인 버튼을 그렸다 — 눌러도 계약이 안 맞는다");
    assert.ok(txt.includes(STALE), "세대가 다른데 이유를 안 말한다");
  });

  // ── d. **모양이 틀리거나 없으면 다르다고 본다**(fail-closed 전수).
  for (const [label, build] of [
    ["build 누락", undefined], ["build 가 null", null], ["build 가 빈 문자열", ""],
    ["build 가 숫자", 11], ["build 가 배열", ["v11"]], ["build 가 객체", { v: "v11" }],
  ]) {
    await T(`T93-d ${label}: fail-closed`, async () => {
      const body = { ...OKB }; if (build !== undefined) body.build = build;
      const c = await boot({ routes: hb(body) });
      assert.equal(c.document.getElementById("share-btn").hidden, true,
        `${label} 인데 계정 기능을 열었다 — 모름은 「같다」가 아니다`);
      assert.ok(allText(c.document.getElementById("mypage")).includes(STALE),
        `${label} 인데 이유를 안 말한다`);
    });
  }

  // ── e. **health 자체를 못 물어봤으면 세대 판정을 하지 않는다.**
  //    그 상태는 이미 「연결 안 됨」으로 닫히고, 여기서 「새 버전이 필요해요」라고 말하면
  //    사용자가 하지 않아도 될 일(앱 재설치)을 한다.
  for (const [label, resp] of [
    ["health 500", { status: 500, body: {} }],
    ["health 끊김", { throw: true }],
  ]) {
    await T(`T93-e ${label}: 세대 불일치라고 말하지 않는다`, async () => {
      const c = await boot({ routes: (m, p) => (p === "/health" ? resp : { throw: true }) });
      const txt = allText(c.document.getElementById("mypage"));
      assert.ok(!txt.includes(STALE), `${label} 인데 「새 버전」이라 말한다`);
      assert.equal(c.document.getElementById("share-btn").hidden, true,
        `${label} 인데 계정 기능을 열었다`);
    });
  }

  // ── f. **가입도 시작하지 않는다.** 옛 화면은 옛 정책 번들 해시로 시작해 policy_stale 을 받는다.
  await T("T93-f 세대가 다르면 가입 화면이 시작조차 안 한다", async () => {
    const c = await boot({ store: {}, routes: hbOpen({ ...OKB, build: "v11-deadbeefdead" }) });
    const gate = c.document.getElementById("gate");
    assert.ok(allText(gate).length >= 0);
    // 게이트를 직접 연다(첫 화면 게이트가 이미 열려 있을 수도 있다).
    const join = walk(gate).find((e) => e._text === "가입 준비 중");
    if (join) join.click();
    await tick(); await tick();
    const txt = allText(gate);
    assert.ok(txt.includes(STALE), "세대가 다른데 가입 화면이 이유를 안 말한다");
    assert.ok(!c.calls.some((x) => x.path === "/policies"),
      "세대가 다른데 약관을 받아 왔다 — 시작하지 않아야 한다");
  });

  // ── g. **다시 읽기(reload)를 스스로 하지 않는다.** 옛 캐시를 그대로 다시 읽어 고리에 빠진다.
  await T("T93-g 세대 불일치가 reload 고리를 만들지 않는다", async () => {
    const c = await boot({ routes: hbOpen({ ...OKB, build: "v11-deadbeefdead" }) });
    assert.equal(c.reloads.n, 0,
      "세대 불일치에서 화면이 스스로 다시 읽었다 — 옛 캐시라 무한 고리가 된다");
  });
}

// ══ T98. **계정 요청에 빌드 계약을 싣는다** (2026-08-27 · 위협 80) ═════════
//
// 서버는 이제 계정 라우트에서 `X-Shh-Build` 를 요구하고, 없거나 다르면 **DB 를 만지기 전에**
// 426 이다. 화면이 한 자리라도 빠뜨리면 그 기능만 조용히 죽는다 — 그래서 전수로 잰다.
{
  const hv = (call) => (call.headers || {})["X-Shh-Build"];
  // 면제 라우트(서버의 `ALWAYS_OPEN`)와 정적 파일은 빼고 전부 검사한다.
  const EXEMPT = /^\/(health|ready|policies)$/;

  await T("T98-a 계정 요청 전부에 세대가 실린다", async () => {
    const c = await boot();
    openFriends(c);
    await tick(6);
    findText(c.document.getElementById("settings"), "로그아웃").click();
    await tick(6);
    const account = c.calls.filter((x) => x.path.startsWith("/") && !EXEMPT.test(x.path));
    assert.ok(account.length >= 3, `계정 요청이 ${account.length}건뿐이다 — 검사가 헛돈다`);
    const missing = account.filter((x) => hv(x) !== CLIENT_BUILD).map((x) => x.method + " " + x.path);
    assert.deepEqual(missing, [], `세대가 안 실린 요청: ${missing.join(", ")}`);
    // 면제 라우트에 억지로 붙이지도 않는다(붙어도 해는 없지만, 계약을 한 곳에서만 읽게 둔다).
    assert.ok(c.calls.some((x) => EXEMPT.test(x.path)), "상태 조회 자체가 없다 — 검사가 헛돈다");
  });

  await T("T98-b 로그인 시작 주소에 세대가 실린다", async () => {
    const c = await boot({ store: {} });
    const gate = c.document.getElementById("gate");
    // 첫 화면은 가입 게이트다. 로그인 갈래로 옮긴 뒤 제공자 버튼을 누른다.
    const toLogin = walk(gate).find((e) => e._text === "이미 계정이 있어요 — 로그인");
    if (toLogin) { toLogin.click(); await tick(4); }
    const b = walk(c.document.getElementById("gate")).find((e) => e._text === "카카오로 로그인");
    assert.ok(b, "로그인 버튼을 못 찾았다");
    b.click();
    // 로그인 시작 주소는 짝 열쇠 요약(SHA-256)을 기다린 뒤 만들어진다(조각 ③) — 해시는 매크로태스크로 풀린다.
    for (let i = 0; i < 6; i++) { await tick(4); await sleep(1); }
    assert.ok(/[?&]b=/.test(c.location.href),
      `로그인 시작 주소에 세대가 없다: ${c.location.href}`);
    assert.ok(c.location.href.includes("b=" + encodeURIComponent(CLIENT_BUILD)),
      "로그인 시작 주소의 세대가 이 화면의 값이 아니다");
  });

  await T("T98-c 426 은 로그아웃이 아니라 갱신 안내다", async () => {
    // ⚠️ **서버가 426 을 주는 상태로 부팅한다.** `/health` 는 세대가 **맞다**고 답한다 —
    //    그래야 「화면 대조」가 아니라 **서버 판정**을 받아서 닫히는지가 재어진다.
    const c = await boot({ routes: (m, p) => (p === "/health"
      ? { status: 200, body: { ok: true, build: CLIENT_BUILD, ready: true, signupReady: true,
                               providers: ["kakao", "naver"] } }
      : { status: 426, body: { error: "앱이 오래된 판이에요", updateRequired: true } }) });
    await tick(8);
    assert.equal(c.store["shh-via"], "kakao", "426 에 로그인 표시를 지웠다 — 로그아웃이 아니다");
    assert.equal(c.reloads.n, 0, "426 에서 스스로 다시 읽었다 — 옛 캐시라 고리가 된다");
    // ★ **닫혔는지도 잰다**(2026-08-27 · 돌연변이 M112 생존). 표시를 안 지운 것만 재면,
    //   426 을 평범한 서버 오류로 읽고 **계정 UI 를 그대로 열어 두는** 코드가 통과한다.
    assert.equal(c.document.getElementById("share-btn").hidden, true,
      "426 을 받고도 계정 기능이 열려 있다 — 옛 화면이 새 서버에 계속 말을 건다");
    assert.ok(allText(c.document.getElementById("mypage")).includes("새 버전이 필요해요"),
      "426 을 받고도 이유를 말하지 않는다");
  });
}

// ══ 별명 — 서버가 받았다고 한 뒤에만 이 기기에 적는다([R-NICK-1] · `PWA3-33` 가) ══════
{
  const nick = async (reply, value = "콩이", store = {}) => {
    const c = await boot({ store: { ...LOGGED_IN(), ...store } });
    const field = walk(c.document.getElementById("settings")).find((e) => e.id === "nickname");
    assert.ok(field, "별명 칸이 없다");
    c.setRoutes((m, p) => (p === "/me/nickname" ? reply : defaultRoutes(m, p)));
    const before = c.calls.length;
    c.TOASTS.length = 0;
    field.value = value;
    const wait = field.handlers.change[0]();
    const locked = field.disabled;
    field.handlers.change[0]();                    // 답을 기다리는 동안 또 눌러도 한 번만 간다
    await wait; await tick();
    return { c, field, locked, sent: c.calls.slice(before) };
  };
  await T("별명 저장 — 새 문으로 한 번만 가고, 답이 온 뒤에 적고 말한다", async () => {
    const { c, field, locked, sent } = await nick({ status: 200, body: { ok: true, name: "콩이" } });
    assert.deepEqual(sent.map((x) => [x.method, x.path, JSON.parse(x.body)]), [["PUT", "/me/nickname", { name: "콩이", me: "u1" }]],
      "별명 저장이 새 문 한 번이 아니다");
    assert.deepEqual([locked, field.disabled], [true, false], "기다리는 동안 칸을 안 잠갔거나 끝나고 안 풀었다");
    assert.equal(c.store["shh-name"], "콩이", "저장됐는데 이 기기에 안 적었다");
    assert.deepEqual(c.TOASTS, ["콩이님으로 부를게요"]);
    assert.equal(c.store["shh-dirty"], "0", "별명 저장이 단어장을 고친 것으로 표시했다");
  });
  for (const [label, reply, say] of [
    ["금칙어", { status: 400, body: { error: "그 별명은 쓸 수 없어요. 다른 별명을 골라 주세요", code: "nickname_rejected" } }, "그 별명은 쓸 수 없어요. 다른 별명을 골라 주세요"],
    ["오프라인", { throw: true }, "별명을 저장하지 못했어요. 잠시 뒤 다시 해주세요."],
    ["500", { status: 500, body: { error: "x" } }, "별명을 저장하지 못했어요. 잠시 뒤 다시 해주세요."]]) {
    await T(`별명 저장 ${label} — 옛 별명을 지키고 성공이라 말하지 않는다`, async () => {
      const { c, field } = await nick(reply, "콩이");
      assert.equal(c.store["shh-name"] || "", "", "거절됐는데 이 기기에 적었다");
      assert.deepEqual(c.TOASTS, [say]);
      assert.deepEqual([field.value, field.disabled], ["콩이", false], "고쳐 쓰려던 말을 지웠거나 칸을 잠근 채 뒀다");
    });
  }
  await T("별명 저장 중 다른 계정이면 그 뒤 단어 저장도 멈춘다", async () => {
    const { c } = await nick({ status: 409, body: { error: "다른 계정으로 로그인돼 있어요. 앱을 새로고침해 주세요", accountChanged: true } });
    assert.deepEqual(c.TOASTS, ["다른 계정으로 로그인돼 있어요. 앱을 새로고침해 주세요"]);
    const n = c.calls.length;
    c.fireOnline(); await tick();
    assert.ok(!c.calls.slice(n).some((x) => x.method === "PUT"), "계정이 바뀐 걸 알고도 저장을 보냈다");
  });
  await T("단어장 저장에는 별명을 싣지 않고, 서버의 별명이 이 기기 것을 이긴다", async () => {
    const c = await boot({ store: { ...LOGGED_IN(), "shh-dirty": "1", "shh-name": "옛별명" },
      routes: (m, p) => (p === "/book" && m === "GET" ? { status: 200, body: { ...BOOK_OK, words: ["사랑"], name: "새별명" } }
        : p === "/book" ? { status: 200, body: { words: [], version: 4 } } : defaultRoutes(m, p)) });
    await tick();
    const put = c.calls.find((x) => x.method === "PUT" && x.path === "/book");
    assert.ok(put && !("name" in JSON.parse(put.body)), "단어장 저장에 별명을 실었거나 저장이 안 갔다");
    assert.equal(c.store["shh-name"], "새별명", "다른 기기에서 바꾼 별명이 안 왔다");
  });
  await T("동기화 답을 기다리는 사이 바꾼 별명을 늦게 온 옛 답이 되돌리지 않는다", async () => {
    let free; const held = new Promise((r) => { free = r; });
    const c = loadClient({ store: LOGGED_IN(), routes: async (m, p) => {
      if (p === "/book" && m === "GET") { await held; return { status: 200, body: { ...BOOK_OK, name: "옛별명" } }; }
      return p === "/me/nickname" ? { status: 200, body: { ok: true, name: "콩이" } } : defaultRoutes(m, p);
    } });
    const ready = (async () => { for (const fn of c.HOOKS.ready) await fn(); })();
    await tick(20);
    assert.ok(c.calls.some((x) => x.method === "GET" && x.path === "/book"), "동기화가 안 시작됐다 — 아래가 헛돈다");
    const field = walk(c.document.getElementById("settings")).find((e) => e.id === "nickname");
    field.value = "콩이"; await field.handlers.change[0]();
    free(); await ready; await tick(20);
    assert.equal(c.store["shh-name"], "콩이", "늦게 온 옛 답이 새 별명을 되돌렸다");
  });
  await T("친구 화면에 별명 신고 경로가 보인다", async () => {
    const c = await boot(); const box = openFriends(c); await tick();
    assert.ok(allText(box).includes("privacy@withshhh.com"), "신고 경로가 없다");
  });
}

const failed = RESULTS.filter((r) => !r[0]);
for (const [pass, name, why] of RESULTS) if (!pass) console.log(`  ✗ ${name}\n      ${why}`);
if (failed.length) {
  console.log(`test-client: ${n - failed.length}/${n} 통과, ${failed.length}개 실패`);
  process.exit(1);
}
console.log(`test-client: ${n}개 통과 — 로그아웃·계정삭제·친구철회 실패 처리 · 저장 완료 판정`
  + ` · 친구 목록 로딩/실패/재시도/스키마/중복요청 · 탭 간 편집 세대 · OAuth 왕복 시간 제한`
  + ` · 가입 화면(준비 중 안내 · 옛 가입 길 0 · 로그인 시작에 짝 열쇠 0 · 탭 저장소 0 · signup_required · 첫 가입 쪽지 안내)`
  + ` · 계정 서버 닫힘(503) 3상태: 표시 보존 · 계정 단정 금지 · 동작 숨김 · 복구`
  + ` · T84 초대 코드 생성은 명시적 POST(코드 없음 정상 표시 · 회전 미호출 · 실패·재시도)`
  + ` · T85 실패한 세션 폐기의 영속 재시도(표식 유지·해제 · 다음 실행 · 초기화 비차단 · 새 세션 보호)`
  + ` · T93 화면·서버 세대 대조(같으면 열림 · 다르면 계정 UI·로그인·가입 차단 · 모양 6종 fail-closed`
  + ` · 못 물어본 것과 구분 · reload 고리 없음)`);
