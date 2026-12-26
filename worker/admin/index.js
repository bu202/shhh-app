// 관리자 웹 — 운영자 전용 Worker(ADM-2). **회원용 앱과 따로 배포한다.** 아직 배포 설정도 주소도 없다.
// ⛔ 바꾸는 버튼이 없다(ADM-4) — GET 만 받는다. ⛔ 신원 확인을 먼저 하고, 못 하면 어떤 주소인지도 안 알려 준다.
import { operatorOf } from "./access.js";
import { record } from "./record.js";
import { statusRows, cleanupRows, backupRows, BACKUP_ROWS } from "./state.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const NO = "읽지 못했어요";
const time = (ms) => ms ? new Date(ms).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "아직 없음";
const cell = (v) => v === null || v === undefined ? `<td class="warn">${NO}</td>`
  : `<td${v.warn ? ' class="warn"' : ""}>${esc("at" in v ? time(v.at) : v.text)}</td>`;
const table = (rows) => `<table>${rows.map(([k, v]) => `<tr><th scope="row">${esc(k)}</th>${cell(v)}</tr>`).join("")}</table>`;

const TABS = {
  "/status": { name: "점검 상태", about: "지금 서비스가 열려 있는지, 점검이 멈춰 있지 않은지 보여 줍니다. 바꾸는 일은 이 화면이 아니라 운영 명령으로 합니다.",
    body: async (env, now) => table(await statusRows(env, now)) },
  "/cleanup": { name: "정리", about: "기간이 지난 기록을 지우는 정리가 언제 돌았는지, 밀린 것이 있는지 보여 줍니다.",
    body: async (env, now) => table(await cleanupRows(env, now)) },
  "/backups": { name: "백업", about: `최근 백업 ${BACKUP_ROWS}개와 확인 결과입니다. 되돌리기는 이 화면에서 할 수 없습니다.`,
    body: async (env) => {
      const rows = await backupRows(env);
      if (!rows) return `<p class="warn">${NO}</p>`;
      if (!rows.length) return "<p>백업이 아직 없어요</p>";
      return `<table><tr><th>찍은 때</th><th>상태</th><th>확인한 때</th><th>오류 표시</th></tr>${rows.map((b) =>
        `<tr><td>${esc(time(b.snapshotAt))}</td><td>${esc(b.status)}</td><td>${esc(time(b.verifiedAt))}</td><td>${esc(b.error || "없음")}</td></tr>`).join("")}</table>`;
    } },
};

function reply(status, title, body, extra = {}) {
  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(title)}</title><style nonce="${nonce}">body{font:16px/1.6 system-ui;max-width:56rem;margin:2rem auto;padding:0 1rem}
nav a{margin-right:1rem}nav a[aria-current]{font-weight:700}table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #ddd;padding:.5rem;text-align:left}small{color:#555}.warn{color:#b00020;font-weight:700}</style>${body}</html>`, {
    status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex",
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, ...extra } });
}

export async function handleAdmin(request, env, opts = {}) {
  const who = await operatorOf(request, env, opts);
  if (!who) return reply(403, "들어올 수 없어요", "<p>운영자만 볼 수 있는 화면이에요.</p>");
  if (request.method !== "GET") return reply(405, "할 수 없는 요청", "<p>이 화면은 보기만 할 수 있어요.</p>", { Allow: "GET" });
  const path = new URL(request.url).pathname;
  const at = path === "/" ? "/status" : path;
  if (!Object.hasOwn(TABS, at)) return reply(404, "없는 화면", "<p>없는 화면이에요.</p>");
  const tab = TABS[at];
  // 접속한 곳은 원문으로 적는다(2026-12-26 사용자 결정). 모르면 못 적는 것이고, 못 적으면 안 연다.
  let recorded = null;
  try {
    recorded = await record(env, { who, from: request.headers.get("CF-Connecting-IP"), action: `보기: ${tab.name}`, reason: "화면 열기", now: opts.now });
  } catch { /* 까닭은 밖으로 안 내보낸다 */ }
  if (!recorded) return reply(503, "잠시 열 수 없어요", recorded === false
    ? "<p>백업이나 점검 공사가 저장을 멈춰 두었어요. 끝난 뒤 다시 열어 주세요.</p>"
    : "<p>열람 기록을 남기지 못해 화면을 열지 않았어요. 별관 장부와 기록용 열쇠를 확인해 주세요.</p>");
  const nav = Object.entries(TABS).map(([p, t]) => `<a href="${p}"${p === at ? ' aria-current="page"' : ""}>${t.name}</a>`).join("");
  return reply(200, `관리자 · ${tab.name}`,
    `<small>${esc(who)}</small><nav>${nav}</nav><h1>${tab.name}</h1><p><small>${tab.about}</small></p>${await tab.body(env, opts.now)}`);
}

export default { fetch: (request, env) => handleAdmin(request, env) };
