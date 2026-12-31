// 바깥 회사가 약속을 지키는지 재는 도구 — `node scripts/measure-outside.mjs kakao | naver | naver-cut | turnstile`
//
// 비유: 표 한 장을 두 번 내 보는 손님이다. 검표소(로그인 회사 · 사람 확인 회사)가 둘째 표를 돌려보내는지,
// 그 바람에 첫 손님의 열쇠까지 죽지는 않는지 본다. 차례 · 횟수 · 판정은 구현 계획 §17 이 원본이다.
//
// ⛔ **사용자의 터미널에서만** 돈다. 비밀값과 돌아온 주소는 글자가 안 보이는 입력으로 받아 메모리에만 둔다 —
//    파일 · 명령 인자 · 환경 변수로 받는 길을 만들지 않는다. 화면에 나가는 글은 전부 `say` 를 지나고,
//    거기 비밀이 섞이면 찍지 않고 멈춘다.
// ⛔ **스스로 다시 보내지 않는다.** 답을 잃으면 그 표가 쓰였는지 알 수 없다 — 그 회차를 버리고 새 로그인으로 간다.
// 묻는 모양과 사람 확인의 판정은 서버 것을 그대로 부른다. 베끼면 우리 서버에 대한 답이 아니다.
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { authorizeUrl, codeRequest, meRequest, uidOf, turnstileRequest, judgeTurnstile,
         RETURN_MAPS, TURNSTILE_ACTION } from "../worker/index.js";

const APP = "https://withshhh.com", HOST = "withshhh.com";
const ALLOWED = new Set(["kauth.kakao.com", "kapi.kakao.com", "nid.naver.com", "openapi.naver.com", "challenges.cloudflare.com"]);
const KEY_WAIT = 10_000, RETRIES = 2;
const OUT = {
  kakao: { reused: "invalid_grant",   // 이미 쓴 코드의 오류 이름(공식 문서 · KOE320)
    unlink: (k) => ["https://kapi.kakao.com/v1/user/unlink", { method: "POST", headers: { Authorization: "Bearer " + k } }],
    cutOk: (r, who) => String(r.j.id) === who },
  // 네이버는 이미 쓴 코드의 오류 이름을 모르고, 연결 끊기는 공개 자료가 두 모양으로 갈린다(공식 안내를 Claude 의 도구가 못 연다).
  // 사용자가 개발자 안내를 보고 번호로 고른다(계획 §17-5 의 2). 어느 쪽이든 증명은 답이 아니라 「그 열쇠가 죽었나」다.
  naver: { reused: null, unlink: null, cutOk: (r) => !r.j.error },
};
const naverForm = (path, fields) => (k, env) => ["https://nid.naver.com/oauth2.0/" + path, { method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ client_id: env.NAVER_ID, client_secret: env.NAVER_SECRET, ...fields(k) }) }];
const NAVER_CUT = {
  1: naverForm("token", (k) => ({ grant_type: "delete", access_token: k, service_provider: "NAVER" })),
  2: naverForm("revoke", (k) => ({ token: k })),
};
class Stop extends Error {}   // 곧바로 멈춘다
class Lost extends Error {}   // 이 회차는 재지 못했다
// 글자가 안 보이는 칸이라 같은 것을 두 번 붙이거나 뒤바꿔도 모른다. 첫 칸의 값은 곧 화면에 찍히므로 그 전에 가른다.
// 뒤바뀜은 모양으로 가를 근거가 없어 글자 수만 보여 주고 사람이 정한다(두 값의 글자 수가 같으면 못 가른다).
const apart = async (hidden, id, secret) => {
  if (id.includes(secret)) throw new Stop("첫 칸에 둘째 칸의 값이 들어 있다 — 첫 칸은 아이디, 둘째 칸은 비밀값이다");
  const yes = await hidden(`받은 글자 수: 아이디 ${id.length} · 비밀값 ${secret.length}\n회사 화면의 글자 수와 맞으면 1, 아니면 0 을 치고 Enter(안 보입니다): `);
  if (yes !== "1") throw new Stop("글자 수가 맞지 않는다고 했다 — 처음부터 다시 돌린다");
};

// ── 보내기 ── 연결을 먼저 열고, 보낼 글을 다 넘긴 때와 첫 답이 온 때를 적는다. 재전송도 주소 따라가기도 없다.
export async function openLine(url) {
  const u = new URL(url), secure = u.protocol === "https:";
  const port = Number(u.port) || (secure ? 443 : 80);
  const sock = await new Promise((ok, no) => {
    const s = secure ? tls.connect({ host: u.hostname, port, servername: u.hostname }) : net.connect({ host: u.hostname, port });
    s.setTimeout(10_000, () => s.destroy(new Error("timeout")));
    s.once(secure ? "secureConnect" : "connect", () => ok(s)); s.once("error", no);
  });
  sock.on("error", () => {});
  return (init = {}) => new Promise((ok, no) => {
    const t0 = performance.now(), body = init.body ? String(init.body) : "";
    let sent = null;
    const timer = setTimeout(() => sock.destroy(new Error("timeout")), 10_000);
    const lost = (e) => { clearTimeout(timer); sock.destroy(); no(e); };
    const req = http.request({ createConnection: () => sock, host: u.hostname, path: u.pathname + u.search, method: init.method || "GET",
      headers: { Host: u.host, ...init.headers, "Content-Length": Buffer.byteLength(body), Connection: "close" } }, (res) => {
      const got = performance.now(); let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { text += c; if (text.length > 65536) lost(new Error("too big")); });
      res.on("error", lost); res.on("aborted", () => lost(new Error("aborted")));
      res.on("end", () => {
        clearTimeout(timer); let j = null;
        try { j = JSON.parse(text); } catch { /* 아래에서 「답을 잃음」으로 본다 */ }
        ok({ status: res.statusCode, j, sent, got, ms: Math.round(got - t0) });
      });
    });
    req.once("finish", () => { sent = performance.now(); });
    req.once("error", lost);
    req.end(body);
  });
}

// ── 글자가 안 보이는 입력 ── 한 글자씩 받는다(줄 단위로 받으면 맥 터미널이 1024자에서 자른다).
export const hiddenInput = ({ stdin, stdout } = process) => (q) => new Promise((ok, no) => {
  stdout.write(q); stdin.setRawMode(true); stdin.setEncoding("utf8"); stdin.resume();
  let s = "";
  const done = (f, v) => { stdin.off("data", on); stdin.setRawMode(false); stdin.pause(); stdout.write("\n"); f(v); };
  const on = (d) => {
    for (const c of d) {
      if (c === "\u0003" || c === "\u0004") return done(no, new Stop("사용자가 멈췄다"));
      if (c === "\r" || c === "\n") { if (s.trim()) return done(ok, s.trim()); }
      else if (c === "\u007f") s = s.slice(0, -1);
      else s += c;
    }
  };
  stdin.on("data", on);
});

const num = (v) => (/^\d{1,10}$/.test(String(v ?? "")) ? Number(v) : null);

// 함께 쓰는 것 — 비밀 목록 · 화면 · 보내기.
export function kit({ print, open }) {
  const secrets = new Set();
  let requests = 0;
  const keep = (v) => { if (v !== undefined && v !== null && String(v).length >= 6) secrets.add(String(v)); return v; };
  // 회사가 준 글자는 짧은 이름 모양이고 비밀이 안 섞였을 때만 적는다.
  const word = (v) => (/^[A-Za-z0-9_.-]{1,40}$/.test(String(v ?? "")) && ![...secrets].some((x) => String(v).includes(x)) ? String(v) : "?");
  const say = (m) => {
    for (const x of secrets) if (m.includes(x)) throw new Stop("비밀이 화면에 나갈 뻔해 멈췄다");
    print(m);
  };
  const lines = (n, [url]) => {
    if (!ALLOWED.has(new URL(url).host) || !url.startsWith("https://")) throw new Stop("정한 곳이 아닌 주소다");
    return Promise.all(Array.from({ length: n }, () => open(url))).catch(() => { throw new Lost("연결하지 못했다"); });
  };
  // 같은 것을 n 번 한꺼번에. 하나라도 답을 잃으면 이 회차는 못 잰 것이다 — 단, 둘 다 끝날 때까지 기다린다.
  // `bare` — 본문 없는 200 도 답으로 친다(연결 끊기만).
  const send = async (request, n = 1, bare = false) => {
    const ls = await lines(n, request);
    requests += n;
    const rs = await Promise.allSettled(ls.map((l) => l(request[1])));
    const got = rs.map((r) => r.value);
    if (bare) for (const r of got) if (r && r.status === 200) r.j ??= {};
    if (got.some((r) => r && (r.status === 429 || r.j?.code === -10))) throw new Stop("회사가 너무 많다고 답했다");
    if (got.some((r) => !r || r.status >= 500 || !r.j || typeof r.j !== "object")) throw new Lost("답을 잃었다");
    return got;
  };
  return { keep, word, say, send, count: () => requests };
}
const overlapped = (rs) => rs.every((r) => r.sent !== null) && Math.max(...rs.map((r) => r.sent)) < Math.min(...rs.map((r) => r.got));

// ── 로그인 회사 ──
// `cutOnly` — 네이버 끊기만 잰다(2026-12-24 · 결정32-가). 네이버는 ② 에서 멈춰 ③ 을 못 쟀는데, 같은 표의 문제는 우리
// 서버가 맡기로 했으므로 표는 한 번씩만 낸다. 끊는 모양은 우리 서버가 쓰는 주소 묶음의 것(1번) 하나다.
// `use` — 재지 않고 로그인 한 번으로 얻은 회원번호를 넘겨준다(`scripts/staging-self.mjs`). 번호는 `keep` 에 든 채라 화면에 못 나간다.
export async function measureLogin({ name, hidden, print, open = openLine, sleep, cutOnly = false, use = null }) {
  const { keep, word, say, send, count } = kit({ print, open }), rule = { ...OUT[name] }, rows = [];
  let retries = 0, logins = 0, stop = null, who = null;
  const env = { APP_ORIGIN: APP }, KEY = name.toUpperCase();
  const back = RETURN_MAPS[Math.max(...Object.keys(RETURN_MAPS).map(Number))](env, APP, name).redirect;

  const login = async () => {
    const state = randomUUID();
    logins++;
    // 네이버는 우리 화면으로 바로 돌아와서, 그 화면의 자바스크립트가 주소의 코드를 곧바로 지운다.
    if (name === "naver" && logins === 1) say(`\n먼저 같은 창에서 아래 주소를 열고 5초 뒤에도 ?code= 가 남는지 보세요. 지워지면 ${HOST} 의 자바스크립트를 끄고 다시 여세요:\n${back}?code=dummy&state=dummy`);
    say(`\n[로그인 ${logins}] 개인정보 보호 창에서 여세요:\n${authorizeUrl(env, back, name, state)}`);
    let miss = "";
    for (let i = 0; i < 3; i++) {
      let u = null;
      const raw = await hidden("돌아온 주소를 붙이고 Enter(안 보입니다): ");
      if (![APP, APP + "/", HOST, HOST + "/"].includes(raw)) keep(raw);   // 코드가 지워진 우리 주소는 비밀이 아니다 — 외우면 다음 로그인 주소가 막힌다
      try { u = new URL(raw); } catch { /* 아래에서 까닭을 말한다 */ }
      if (u && u.origin + u.pathname === back && u.searchParams.get("state") === state) {
        if (u.searchParams.get("code")) return { state, code: keep(u.searchParams.get("code")) };
        throw new Stop("로그인 회사가 코드 없이 돌려보냈다: " + word(u.searchParams.get("error")));
      }
      // 까닭은 정해 둔 글로만 말한다 — 붙인 글자는 한 자도 되돌려 찍지 않는다.
      miss = !u ? "주소 모양이 아니다"
        : u.origin + u.pathname !== back ? (u.pathname.endsWith("/authorize") ? "로그인하기 전의 주소다" : "돌아올 자리의 주소가 아니다")
        : u.search === "" ? `주소 뒤쪽이 지워졌다 — ${HOST} 의 자바스크립트를 끄고 위의 로그인 주소를 다시 연다`
        : u.searchParams.has("state") ? "다른 로그인의 주소다" : "로그인 표식이 없는 주소다";
      say(`이번 로그인의 주소가 아니에요(${miss}). 다시 붙여 주세요.`);
    }
    throw new Stop(`돌아온 주소를 읽지 못했다(${miss})`);
  };
  const submit = async ({ code, state }, n) => {
    const rs = await send(codeRequest(env, back, name, code, state), n);
    for (const r of rs) { keep(r.j.access_token); keep(r.j.refresh_token); keep(r.j.id_token); }
    return rs;
  };
  const won = (r) => r.status === 200 && typeof r.j.access_token === "string" && r.j.access_token !== "";
  const why = (r) => word(r.j.error) + (r.j.error_code ? "/" + word(r.j.error_code) : "");
  const refused = (r) => { if (rule.reused && r.j.error !== rule.reused) throw new Stop("둘째 표의 거절 까닭이 「이미 쓴 표」가 아니다: " + why(r)); return why(r); };
  const shape = (r) => ({ accessLen: r.j.access_token.length, accessSec: num(r.j.expires_in),
    refreshLen: typeof r.j.refresh_token === "string" ? r.j.refresh_token.length : 0, refreshSec: num(r.j.refresh_token_expires_in) });
  // 열쇠가 살아 있나. 회원번호는 「같다/다르다」만 쓴다.
  const alive = async (r) => {
    const [m] = await send(meRequest(name, r.j.access_token)), id = keep(uidOf(name, m.j));
    if (m.status === 401) return false;
    if (m.status !== 200 || !id) throw new Stop("회원번호 창구가 뜻밖의 답을 했다: " + m.status);
    if (who !== null && String(id) !== who) throw new Stop("회원번호가 바뀌었다");
    who = String(id);
    return true;
  };

  const inTurn = async (row) => {
    const c = await login(), [a] = await submit(c);
    if (!won(a)) throw new Stop("첫 표가 거절됐다: " + why(a));
    Object.assign(row, shape(a), { ms: [a.ms] });
    if (!(await alive(a))) throw new Stop("방금 받은 열쇠가 안 된다");
    const [b] = await submit(c);
    row.ms.push(b.ms); row.passed = 1 + won(b);
    if (won(b)) throw new Stop("같은 표가 두 번 통과했다");
    row.second = refused(b);
    await sleep(KEY_WAIT);
    row.keyAlive = await alive(a);
    if (!row.keyAlive) throw new Stop("둘째 표를 낸 뒤 첫 열쇠가 죽었다");
  };
  const atOnce = async (row) => {
    const rs = await submit(await login(), 2), ok = rs.filter(won);
    Object.assign(row, { passed: ok.length, ms: rs.map((r) => r.ms), overlapped: overlapped(rs) });
    if (ok.length === 2) throw new Stop("같은 표가 두 번 통과했다");
    if (ok.length === 0) throw new Stop("동시에 낸 두 표가 모두 거절됐다: " + rs.map(why).join(" · "));
    row.second = refused(rs.find((r) => !won(r)));
    Object.assign(row, shape(ok[0]));
    await sleep(KEY_WAIT);
    row.keyAlive = await alive(ok[0]);
    if (!row.keyAlive) throw new Stop("동시에 낸 뒤 이긴 열쇠가 죽었다");
    if (!row.overlapped) throw new Lost("두 제출이 겹치지 않았다");
    return ok[0];
  };
  const cut = async (row, key) => {
    const [r] = await send(rule.unlink(key.j.access_token, env), 1, true);
    if (r.status !== 200 || !rule.cutOk(r, who)) throw new Stop("연결 끊기가 뜻밖의 답을 했다: " + r.status);
    await sleep(KEY_WAIT);
    row.deadAfterCut = !(await alive(key));
    if (!row.deadAfterCut) throw new Stop("연결을 끊었는데 열쇠가 살아 있다");
  };
  const cutAlone = async (row) => {
    const [a] = await submit(await login());
    if (!won(a)) throw new Stop("첫 표가 거절됐다: " + why(a));
    Object.assign(row, shape(a), { ms: [a.ms] });
    if (!(await alive(a))) throw new Stop("방금 받은 열쇠가 안 된다");
    await cut(row, a);
  };
  const round = async (step, run) => {
    for (;;) {
      const row = { step };
      rows.push(row);
      try { await run(row); row.ok = true; say(line(row)); return; } catch (e) {
        row.ok = false; row.why = e instanceof Stop || e instanceof Lost ? e.message : "도구 오류";
        if (!(e instanceof Lost)) throw e;
        say(line(row));
        if (++retries > RETRIES) throw new Stop("다시 할 수 있는 횟수를 넘겼다");
      }
    }
  };

  try {
    env[KEY + "_ID"] = await hidden("앱 아이디(REST API 키 · Client ID): ");
    env[KEY + "_SECRET"] = keep(await hidden("비밀값(Client Secret): "));
    await apart(hidden, env[KEY + "_ID"], env[KEY + "_SECRET"]);
    if (use) {
      await round("회원번호", async (row) => {
        const [a] = await submit(await login());
        if (!won(a)) throw new Stop("첫 표가 거절됐다: " + why(a));
        if (!(await alive(a))) throw new Stop("방금 받은 열쇠가 안 된다");
        row.done = await use(who, Stop);
      });
      return finish({ name: name + "-self", rows, stop, logins, requests: count(), cut: false }, say);
    }
    if (cutOnly) rule.unlink = NAVER_CUT[1];
    else if (name === "naver") {
      say("네이버 개발자 안내의 「연동 해제(토큰 삭제)」 를 보고 고르세요.\n  1 = 주소 끝이 /oauth2.0/token 이고 grant_type=delete\n  2 = 주소 끝이 /oauth2.0/revoke\n  0 = 둘 다 아니거나 모르겠다(연결 끊기를 안 잰다)");
      const pick = await hidden("번호 하나와 Enter(안 보입니다): ");
      if (!/^[012]$/.test(pick)) throw new Stop("0 · 1 · 2 가운데 하나가 아니다");
      rule.unlink = NAVER_CUT[pick] ?? null;
      say("고른 번호: " + pick);
    }
    for (let i = 0; i < 3 && cutOnly; i++) await round("③", cutAlone);
    for (let i = 0; i < 2 && !cutOnly; i++) await round("①", inTurn);
    for (let i = 0; i < 5 && !cutOnly; i++) await round(i >= 2 && rule.unlink ? "②③" : "②", async (row) => {
      const key = await atOnce(row);
      if (i >= 2 && rule.unlink) await cut(row, key);
    });
    if (!rule.unlink) say("③ 은 비워 뒀다 — 이 회사의 연결 끊기 모양을 아직 모른다.");
  } catch (e) { stop = e instanceof Stop ? e.message : "도구 오류"; }
  return finish({ name: cutOnly ? name + "-cut" : name, rows, stop, logins, requests: count(), cut: !!rule.unlink }, say);
}

// ── 사람 확인 회사 ── 표는 진짜 화면에서 사람이 직접 푼다. 아래 글을 그 화면의 개발자 도구에 붙인다.
export const widgetSnippet = (siteKey, action) => `(()=>{const d=document.body.appendChild(document.createElement("div"));`
  + `d.style.cssText="position:fixed;top:0;left:0;z-index:2147483647;background:#fff;padding:16px";`
  + `const go=()=>turnstile.render(d,{sitekey:${JSON.stringify(siteKey)},action:${JSON.stringify(action)},callback:(t)=>{`
  + `const b=d.appendChild(document.createElement("button"));b.textContent="표 복사";`
  + `b.onclick=()=>navigator.clipboard.writeText(t).then(()=>d.remove())}});`
  + `if(window.turnstile)return go();const s=document.createElement("script");`
  + `s.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";s.onload=go;document.head.append(s)})()`;

export async function measureTurnstile({ hidden, print, open = openLine, sleep }) {
  const { keep, word, say, send, count } = kit({ print, open }), rows = [];
  let stop = null, secret, siteKey;
  const ticket = async (action) => {
    say(`\n${APP} 화면의 개발자 도구에 붙이고, 사람 확인을 푼 뒤 「표 복사」를 누르세요:\n${widgetSnippet(siteKey, action)}`);
    return keep(await hidden("복사한 표를 붙이고 Enter(안 보입니다): "));
  };
  const verify = async (t, n) => {
    const rs = await send(turnstileRequest(secret, t), n);
    if (rs.some((r) => r.status !== 200)) throw new Lost("정상 상태(200)가 아닌 답이라 믿을 수 없다: " + rs.map((r) => r.status).join(","));
    return rs.map((r) => ({ ...r, verdict: judgeTurnstile(r.j, r.status, HOST), codes: [r.j["error-codes"] ?? []].flat().map(word).join(",") }));
  };
  const passed = (rs) => rs.filter((r) => r.j.success === true).length;
  // 거절은 「이미 쓴 표」일 때만 거절로 친다 — 비밀값이 틀려서 난 거절을 약속을 지킨 것으로 읽지 않는다.
  const refused = (r) => { if (r.j.success !== true && !r.codes.split(",").includes("timeout-or-duplicate")) throw new Stop("거절 까닭이 「이미 쓴 표」가 아니다: " + (r.codes || "?")); };
  const round = async (step, run) => {
    const row = { step }; rows.push(row);
    try { await run(row); row.ok = true; } catch (e) {
      row.ok = false; row.why = e instanceof Stop || e instanceof Lost ? e.message : "도구 오류";
      if (!(e instanceof Lost)) throw e;
    }
    say(line(row));
  };
  try {
    siteKey = await hidden("위젯의 사이트 키: ");
    if (!/^[\w-]{10,64}$/.test(siteKey)) throw new Stop("사이트 키 모양이 아니다");
    secret = keep(await hidden("위젯의 비밀 키: "));
    await apart(hidden, siteKey, secret);
    await round("④", async (row) => {
      const t = await ticket(TURNSTILE_ACTION), [a] = await verify(t);
      row.first = a.verdict; row.ms = [a.ms];
      if (a.verdict !== "ok") throw new Stop("첫 확인이 통과하지 못했다: " + (a.codes || "용도 이름이나 주소가 다르거나 비었다"));
      const [b] = await verify(t); refused(b);
      await sleep(6000);
      const [c] = await verify(t); refused(c);
      row.ms.push(b.ms, c.ms); row.again = passed([b]) === 1; row.after6s = passed([c]) === 1;
    });
    for (let i = 0; i < 2; i++) await round("⑤", async (row) => {
      const rs = await verify(await ticket(TURNSTILE_ACTION), 2);
      rs.forEach(refused);
      Object.assign(row, { passed: passed(rs), ms: rs.map((r) => r.ms), overlapped: overlapped(rs) });
      if (!row.overlapped) throw new Lost("두 확인이 겹치지 않았다");
      if (row.passed === 0) throw new Stop("처음 낸 표가 둘 다 거절됐다");
    });
    await round("⑥", async (row) => {
      const [r] = await verify(await ticket("measure"));
      Object.assign(row, { ms: [r.ms], sameAction: r.j.action === "measure", sameHost: r.j.hostname === HOST, ours: r.verdict });
      if (r.j.success !== true) throw new Stop("표가 거절됐다: " + (r.codes || "?"));
      if (!row.sameAction || !row.sameHost || row.ours !== "rejected") throw new Stop("용도 이름 · 주소 대조가 일을 안 한다");
    });
  } catch (e) { stop = e instanceof Stop ? e.message : "도구 오류"; }
  return finish({ name: "turnstile", rows, stop, requests: count() }, say);
}

const line = (row) => "  " + JSON.stringify(row);
function finish(r, say) {
  const out = { ...r, complete: r.stop === null && r.rows.every((x) => x.ok || r.name !== "turnstile") };
  say("\n── 결과(이 줄들을 그대로 전해 주세요 · 비밀은 없습니다) ──");
  for (const row of r.rows) say(line(row));
  say(JSON.stringify({ ...out, rows: r.rows.length }));
  if (r.stop) say("멈춘 까닭: " + r.stop);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = process.argv[2];
  if (process.argv.length !== 3 || !(Object.hasOwn(OUT, name) || name === "naver-cut" || name === "turnstile")) {
    console.log("사용법: node scripts/measure-outside.mjs kakao | naver | naver-cut | turnstile   (비밀값은 실행한 뒤 물어본다)");
    process.exit(2);
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) { console.log("사용자의 터미널에서 직접 돌려 주세요."); process.exit(2); }
  const io = { name, hidden: hiddenInput(), print: console.log, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
  const r = await (name === "turnstile" ? measureTurnstile(io)
    : measureLogin(name === "naver-cut" ? { ...io, name: "naver", cutOnly: true } : io));
  process.exit(r.complete ? 0 : 1);
}
