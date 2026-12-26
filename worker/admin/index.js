// 관리자 웹 — 운영자 전용 Worker(ADM-2). **회원용 앱과 따로 배포한다.** 아직 배포 설정도 주소도 없다.
// ⛔ 운영 상태를 바꾸는 버튼은 없다(ADM-4). 바꾸는 것은 회원 조치 셋뿐이고 `/act/*` 만 받는다(설계서 §4-13).
// ⛔ 신원 확인을 먼저 하고, 못 하면 어떤 주소인지도 안 알려 준다.
import { operatorOf } from "./access.js";
import { record } from "./record.js";
import { statusRows, cleanupRows, backupRows, countRows, readRows, BACKUP_ROWS, READ_ROWS } from "./state.js";
import { isAct, memberOf, memberRows, runAct, MEMBER_ROWS } from "./members.js";
import { withFence } from "../fence.js";
import { acquireLease, releaseLease, LEASE_MODES_CLEANUP, LEASE_MODES_REQUEST } from "../ledger.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const NO = "읽지 못했어요";
const time = (ms) => ms ? new Date(ms).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "아직 없음";
const cell = (v) => v === null || v === undefined ? `<td class="warn">${NO}</td>`
  : `<td${v.warn ? ' class="warn"' : ""}>${esc("at" in v ? time(v.at) : v.text)}</td>`;
const table = (rows) => `<table>${rows.map(([k, v]) => `<tr><th scope="row">${esc(k)}</th>${cell(v)}</tr>`).join("")}</table>`;

const grid = (head, rows) => `<table><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr>${rows.map((r) =>
  `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`;
const pager = (at, page, more) => `<p>${page > 1 ? `<a href="${at}?p=${page - 1}">앞 쪽</a> ` : ""}${more ? `<a href="${at}?p=${page + 1}">다음 쪽</a>` : ""}</p>`;

const PROVIDER = { kakao: "카카오", naver: "네이버", google: "구글", apple: "애플" };
const STATE = { active: "이용 중", suspended: "회원이 스스로 멈춤", blocked: "운영자가 막음", leaving: "나가는 중" };
const memberCells = (m) => [esc(PROVIDER[m.provider] || m.provider), esc(m.nickname || "없음"), esc(time(m.createdAt)),
  STATE[m.state], m.hasBirthdate ? "가려 둠" : "없음"];
const HEAD = ["가입 방법", "별명", "가입한 때", "상태", "생년월일"];

// 결과 이름의 쉬운 말. 여기 없는 이름은 이름 그대로 보인다 — 모르는 것을 숨기지 않는다.
const OUTCOME = {
  ready: "로그인 성공", done: "가입 완료", signup_note: "처음 온 분 — 가입으로 넘어감", signup_required: "아직 가입하지 않은 분",
  suspended: "스스로 멈춘 회원 — 다시 시작 안내", blocked: "운영자가 막은 회원", leaving: "탈퇴가 끝나지 않은 회원",
  denied: "실패 — 손님이 취소", provider_failed: "실패 — 제공자가 거절", provider_retry: "실패 — 제공자가 답을 못 함",
  raced: "실패 — 도중에 로그인 상태가 바뀜", outdated: "실패 — 오래된 화면",
  back_not_allowed: "실패 — 허용되지 않은 주소", app_provider: "실패 — 앱에서 아직 안 되는 제공자",
  provider_unready: "실패 — 제공자 설정이 덜 됨", login_unready: "실패 — 로그인 설정이 덜 됨", resume_unready: "실패 — 다시 시작 설정이 덜 됨",
  signup_failed: "실패 — 가입 오류",
  passed: "통과", rejected: "실패 — 확인되지 않음", bad_request: "실패 — 잘못된 요청", already_member: "실패 — 이미 가입한 분",
  no_answer: "중단 — 확인 회사의 답이 끊김",
};
const counts = (rows, who) => !rows ? `<p class="warn">${NO}</p>` : !rows.length ? "<p>최근 30일 기록이 없어요</p>"
  : grid([...(who ? [who] : []), "결과", "오늘", "7일", "30일"], rows.map((r) => [
    ...(who ? [esc(PROVIDER[r.scope.split("/")[1]] || r.scope)] : []), esc(OUTCOME[r.outcome] || r.outcome),
    ...[r.d1, r.d7, r.d30].map((n) => `${esc(n)}번`)]));

const TABS = {
  "/members": { name: "회원", lease: true, about: `가입한 회원을 최근 순서로 ${MEMBER_ROWS}명씩 보여 줍니다. 생년월일은 가려져 있고, 한 사람씩 다시 확인을 거쳐야 열립니다. 막기 · 풀기 · 삭제도 한 사람씩 합니다.`,
    body: async (env, now, page) => {
      const { rows, more } = await memberRows(env, page);
      if (!rows.length) return "<p>보여 줄 회원이 없어요</p>";
      return "<p><small>「열기」를 누르면 다시 확인 화면이 먼저 나올 수 있어요. 확인을 마친 뒤 이 화면으로 돌아와 한 번 더 눌러 주세요.</small></p>"
        + grid([...HEAD, "조치"], rows.map((m) => [...memberCells(m),
          `<form method="post" action="/act/member"><input type="hidden" name="uid" value="${esc(m.uid)}"><button>열기</button></form>`]))
        + pager("/members", page, more);
    } },
  "/idv": { name: "본인확인", about: "본인확인이 통과 · 실패 · 중단된 횟수입니다. 누구인지는 남기지 않습니다. 너무 자주 시도해 막힌 것은 세지 않습니다. 만 14세 미만이라 막힌 것은 아무것도 남기지 않으므로 여기에도 없습니다. 손님이 확인 창을 그냥 닫은 것은 서버가 알 수 없어 세지 못합니다.",
    body: async (env, now) => counts(await countRows(env, "idv", now)) },
  "/providers": { name: "로그인 제공자", about: "제공자마다 가입과 로그인이 몇 번 되고 몇 번 안 됐는지 보여 줍니다. 누가 보냈는지 확인할 수 없는 요청은 세지 않습니다. 제공자 설정은 여기서 바꿀 수 없습니다.",
    body: async (env, now) => `<h2>가입</h2>${counts(await countRows(env, "signup", now), "제공자")}<h2>로그인</h2>${counts(await countRows(env, "login", now), "제공자")}` },
  "/status": { name: "점검 상태", about: "지금 서비스가 열려 있는지, 점검이 멈춰 있지 않은지, 서버가 답하지 못한 요청이 있었는지 보여 줍니다. 백업이나 점검 공사가 저장을 멈춘 동안과 별관 장부까지 멈춘 때의 요청은 세지 못합니다. 바꾸는 일은 이 화면이 아니라 운영 명령으로 합니다.",
    body: async (env, now) => table(await statusRows(env, now)) },
  "/cleanup": { name: "정리", about: "기간이 지난 기록을 지우는 정리가 언제 돌았는지, 밀린 것이 있는지 보여 줍니다.",
    body: async (env, now) => table(await cleanupRows(env, now)) },
  "/reads": { name: "열람 기록", about: "운영자가 언제 어디서 무엇을 열어 보고 무엇을 하려 했는지 보여 줍니다. 2년 동안 보관합니다.",
    body: async (env, now, page) => {
      // ⚠️ 이 안내 글은 권고 문구다 — 사용자가 확정하면 「(확정 전 문구)」를 지운다(docs/USER_TODO.md).
      const note = "<p>실제로 본 횟수가 아니라 열어 보려 한 횟수예요. 첫 기록에 실패한 시도는 여기에 없어요. <small>(확정 전 문구)</small></p>";
      const got = await readRows(env, page);
      if (!got) return `${note}<p class="warn">${NO}</p>`;
      // 회원 칸은 되돌릴 수 없는 표식의 앞부분이다 — 같은 회원인지만 견줄 수 있고 누구인지는 알 수 없다.
      return note + grid(["때", "누가", "어디서", "무엇을", "까닭", "회원 표식"], got.rows.map((r) => [time(r.read_at), r.admin_name, r.access_from,
        r.action, r.reason, r.subject_ref.slice(0, 8)].map(esc))) + pager("/reads", page, got.more);
    } },
  "/backups": { name: "백업", about: `최근 백업 ${BACKUP_ROWS}개와 확인 결과입니다. 되돌리기는 이 화면에서 할 수 없습니다.`,
    body: async (env) => {
      const rows = await backupRows(env);
      if (!rows) return `<p class="warn">${NO}</p>`;
      if (!rows.length) return "<p>백업이 아직 없어요</p>";
      return `<table><tr><th>찍은 때</th><th>상태</th><th>확인한 때</th><th>오류 표시</th></tr>${rows.map((b) =>
        `<tr><td>${esc(time(b.snapshotAt))}</td><td>${esc(b.status)}</td><td>${esc(time(b.verifiedAt))}</td><td>${esc(b.error || "없음")}</td></tr>`).join("")}</table>`;
    } },
};

const ACT = { birthdate: "생년월일 열기", block: "막기", unblock: "풀기", delete: "삭제" };
const SAID = {
  no_member: "그 회원이 없어요. 이미 탈퇴했을 수 있어요.", leaving: "탈퇴가 진행 중인 회원이라 아무것도 하지 않았어요.",
  unchanged: "이미 그 상태라 바뀐 것이 없어요.", no_birthdate: "보관한 생년월일이 없어요.",
  key_mismatch: "삭제 표식을 만드는 열쇠가 앱과 다르거나 없어서 지우지 않았어요. 설정을 확인해 주세요.",
  failed: "끝내지 못했어요. 회원 화면에서 지금 상태를 확인해 주세요.",
};
const REASON_MAX = 200;
const actForm = (uid, act, about, more = "") => `<form method="post" action="/act/do"><h2>${ACT[act]}</h2><p>${about}</p>
<input type="hidden" name="uid" value="${esc(uid)}"><input type="hidden" name="act" value="${act}">
<label>까닭 <input name="reason" required maxlength="${REASON_MAX}" autocomplete="off"></label> ${more}<button>${ACT[act]}</button></form>`;
function memberPage(m) {
  const forms = m.state === "leaving" ? [`<p>${SAID.leaving}</p>`] : [
    m.hasBirthdate ? actForm(m.uid, "birthdate", "이 회원의 생년월일을 한 번 보여 줍니다. 까닭과 함께 기록됩니다.") : "",
    m.state === "blocked" ? actForm(m.uid, "unblock", "다시 이용할 수 있게 합니다. 회원이 막히기 전에 스스로 멈춘 상태였다면 그 상태로 돌아갑니다.")
      : actForm(m.uid, "block", "모든 기기에서 로그아웃되고, 운영자가 풀 때까지 로그인할 수 없습니다. 친구에게도 보이지 않습니다."),
    actForm(m.uid, "delete", "계정과 단어장, 친구 관계를 모두 지웁니다. <b>되돌릴 수 없습니다.</b>",
      '<label>확인을 위해 「삭제」라고 써 주세요 <input name="confirm" required autocomplete="off"></label> '),
  ];
  return grid(HEAD, [memberCells(m)]) + forms.join("");
}

function reply(status, title, body, extra = {}) {
  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(title)}</title><style nonce="${nonce}">body{font:16px/1.6 system-ui;max-width:56rem;margin:2rem auto;padding:0 1rem}
nav a{margin-right:1rem}nav a[aria-current]{font-weight:700}table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:left}small{color:#555}.warn{color:#b00020;font-weight:700}</style>${body}</html>`, {
    status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", // 「no-referrer」면 브라우저가 폼의 Origin 을 null 로 보내 우리 출처 확인이 우리 버튼을 막는다.
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex",
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`, ...extra } });
}

// 열거나 하기 **전에** 적는다. 못 적었으면 그 답을 돌려준다(적었으면 null).
// 접속한 곳은 원문으로 적는다(2026-12-26 사용자 결정). 모르면 못 적는 것이고, 못 적으면 안 연다.
async function notRecorded(request, env, line) {
  let recorded = null;
  try { recorded = await record(env, { from: request.headers.get("CF-Connecting-IP"), ...line }); }
  catch { /* 까닭은 밖으로 안 내보낸다 */ }
  if (recorded) return null;
  return reply(503, "잠시 열 수 없어요", recorded === false
    ? "<p>백업이나 점검 공사가 저장을 멈춰 두었어요. 끝난 뒤 다시 열어 주세요.</p>"
    : "<p>열람 기록을 남기지 못해 화면을 열지 않았어요. 별관 장부와 기록용 열쇠를 확인해 주세요.</p>");
}

// 본관을 만지는 일은 임차증을 쥔 동안에만 한다. 점검 상태가 허락하지 않으면 null 이다.
async function withLease(env, modes, now, fn) {
  const lease = await acquireLease(env, modes, now);
  if (!lease) return null;
  try { return await fn(withFence(env, lease), lease); }
  finally { try { await releaseLease(env, lease); } catch { /* 남은 임차증은 복원을 막는다 — 맞는 방향이다 */ } }
}
const CLOSED = "<p class=\"warn\">지금은 점검 중이라 회원 자료를 열 수 없어요.</p>";

async function handleAct(request, env, url, who, now) {
  if (request.method === "GET" || request.method === "HEAD")
    return reply(200, "다시 확인", '<p>다시 확인을 마쳤어요. <a href="/members">회원 화면</a>으로 돌아가 「열기」를 한 번 더 눌러 주세요.</p>');
  if (request.method !== "POST") return reply(405, "할 수 없는 요청", "<p>할 수 없는 요청이에요.</p>", { Allow: "GET, HEAD, POST" });
  const bad = (m) => reply(400, "다시 해 주세요", `<p>${m}</p><p><a href="/members">회원 화면</a></p>`);
  if (request.headers.get("Origin") !== url.origin) return reply(403, "들어올 수 없어요", "<p>이 화면의 버튼으로만 할 수 있어요.</p>");
  if (!(Number(request.headers.get("Content-Length") || 0) <= 4096)) return bad("보낸 내용이 너무 길어요.");
  const f = new URLSearchParams(await request.text()), uid = f.get("uid") || "";
  if (!/^[0-9a-f]{32}$/.test(uid)) return bad("어느 회원인지 알 수 없어요.");

  const open = url.pathname === "/act/member", act = f.get("act") || "", reason = (f.get("reason") || "").trim();
  if (!open) {
    if (!isAct(act)) return bad("할 수 없는 조치예요.");
    if (!reason || reason.length > REASON_MAX) return bad(`까닭을 ${REASON_MAX}자 안으로 써 주세요.`);
    if (act === "delete" && f.get("confirm") !== "삭제") return bad("「삭제」라고 정확히 써야 지울 수 있어요.");
  }
  const stop = await notRecorded(request, env, { who, uid, now, action: open ? "회원 한 명 열기" : ACT[act], reason: open ? "조치 화면 열기" : reason });
  if (stop) return stop;

  let r;
  try {
    r = await withLease(env, LEASE_MODES_CLEANUP, now, async (fe, lease) => open
      ? { member: await memberOf(fe, uid) } : runAct(fe, { act, uid, now, lease }));
  } catch { r = { code: "failed" }; }
  if (!r) return reply(503, "잠시 할 수 없어요", CLOSED);
  const back = '<p><a href="/members">회원 화면</a></p>';
  if (open && r.member) return reply(200, "회원 한 명", `<h1>회원 한 명</h1>${memberPage(r.member)}${back}`);
  const code = open && !r.code ? "no_member" : r.code;
  if (code !== "done") return reply(code === "failed" || code === "key_mismatch" ? 500 : 409, ACT[act] || "회원 한 명", `<p class="warn">${SAID[code]}</p>${back}`);
  return reply(200, ACT[act], `<h1>${ACT[act]}</h1><p>${act === "birthdate" ? `생년월일: <b>${esc(r.birthdate)}</b>` : `${ACT[act]}를 마쳤어요.`}</p>${back}`);
}

export async function handleAdmin(request, env, opts = {}) {
  const url = new URL(request.url), now = opts.now ?? Date.now();
  const acting = url.pathname.startsWith("/act/");
  const who = await operatorOf(request, env, { ...opts, now, stepup: acting });
  if (!who) return reply(403, "들어올 수 없어요", "<p>운영자만 볼 수 있는 화면이에요.</p>");
  if (acting && ["/act/member", "/act/do"].includes(url.pathname)) return handleAct(request, env, url, who, now);
  if (request.method !== "GET") return reply(405, "할 수 없는 요청", "<p>이 화면은 보기만 할 수 있어요.</p>", { Allow: "GET" });
  const at = url.pathname === "/" ? "/status" : url.pathname;
  if (!Object.hasOwn(TABS, at)) return reply(404, "없는 화면", "<p>없는 화면이에요.</p>");
  const tab = TABS[at], p = url.searchParams.get("p") || "1";
  const page = /^[1-9]\d{0,4}$/.test(p) ? Number(p) : 1;
  const stop = await notRecorded(request, env, { who, now, action: `보기: ${tab.name}`, reason: "화면 열기" });
  if (stop) return stop;
  let body;
  if (tab.lease) {
    try { body = (await withLease(env, LEASE_MODES_REQUEST, now, (fe) => tab.body(fe, now, page))) ?? CLOSED; }
    catch { body = `<p class="warn">${NO}</p>`; }
  } else body = await tab.body(env, now, page);
  const nav = Object.entries(TABS).map(([p, t]) => `<a href="${p}"${p === at ? ' aria-current="page"' : ""}>${t.name}</a>`).join("");
  return reply(200, `관리자 · ${tab.name}`,
    `<small>${esc(who)}</small><nav>${nav}</nav><h1>${tab.name}</h1><p><small>${tab.about}</small></p>${body}`);
}

export default { fetch: (request, env) => handleAdmin(request, env) };
