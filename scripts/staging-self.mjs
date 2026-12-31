// 내 계정 한 줄을 연습용 장부에 넣는다 — `node scripts/staging-self.mjs kakao | naver` (2026-12-31 사용자 결정 「가」)
//
// 비유: 새 회원을 안 받는 연습 가게의 명부에 내 이름표 한 장만 끼운다. 이름표의 번호는 아무도 안 본다.
// ⛔ **사용자의 터미널에서만** 돈다. 회원번호 · 회사 비밀값 · Cloudflare 열쇠는 메모리에만 있고 화면 · 파일 · 명령 인자에 없다.
// ⛔ **운영 장부를 거부한다** — 번호가 설정의 운영 장부와 같거나, Cloudflare 가 말한 이름이 연습용 이름과 다르면 로그인 전에 멈춘다.
// ⚠️ **가입 흐름을 시험한 것이 아니다.** 동의한 적이 없으므로 정책 기록(`policy_events`)을 만들지 않는다.
// 지울 때는 앱의 「계정 삭제」로 지운다(삭제 표식이 남는다). 순서는 `docs/OPS_RUNBOOK.md` §19-2 의 6번 항목.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { measureLogin, hiddenInput } from "./measure-outside.mjs";

const API = "https://api.cloudflare.com/client/v4", DB_NAME = "shhh-db-order-staging";
class Refused extends Error {}

export function target(config) {
  const real = config.d1_databases.map((d) => d.database_id), all = config.env.preview.d1_databases.filter((d) => d.binding === "DB");
  if (all.length !== 1 || all[0].database_name !== DB_NAME || real.includes(all[0].database_id)) throw new Refused("설정의 연습용 장부가 정한 것이 아니다");
  return all[0].database_id;
}

// 연습용 장부를 연다. 로그인보다 먼저 한다 — 여기서 막히면 회사 비밀값을 칠 일도 없다.
export async function openLedger({ config, token, fetch = globalThis.fetch }) {
  const id = target(config);
  const call = async (path, body) => {
    let j = null;
    try {
      const r = await fetch(API + path, { method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
      j = await r.json();
    } catch { /* 답 원문에는 번호가 섞일 수 있어 아래의 정해 둔 글로만 말한다 */ }
    return j?.success === true ? j.result : null;
  };
  const found = [];
  for (const a of (await call("/accounts")) ?? []) {
    const db = await call(`/accounts/${a.id}/d1/database/${id}`);
    if (db) found.push({ path: `/accounts/${a.id}/d1/database/${id}/query`, name: db.name });
  }
  if (found.length !== 1 || found[0].name !== DB_NAME) throw new Refused("Cloudflare 에서 연습용 장부를 못 찾았다(npx wrangler login 을 했나)");
  const query = async (sql, params = []) => {
    const r = await call(found[0].path, { sql, params });
    if (r?.length !== 1 || r[0].success !== true) throw new Refused("연습용 장부가 답하지 않았다");
    return r[0];
  };
  await query("SELECT count(*) AS n FROM users");
  return {
    // 넣고, 정확히 한 줄인지 본다. 이미 있으면 그대로 둔다.
    async put(provider, subject, now = Date.now()) {
      const w = await query("INSERT INTO users (id, provider, provider_subject, session_version, created_at) VALUES (?, ?, ?, 0, ?) ON CONFLICT (provider, provider_subject) DO NOTHING",
        [randomUUID().replace(/-/g, ""), provider, subject, now]);
      const c = await query("SELECT count(*) AS n FROM users WHERE provider = ? AND provider_subject = ?", [provider, subject]);
      if (c.results?.[0]?.n !== 1) throw new Refused("넣은 뒤 한 줄이 아니다");
      return w.meta?.changes ? "넣었다" : "이미 있었다";
    },
  };
}

export async function main({ name, config, token, hidden, print, sleep, open, fetch }) {
  let ledger;
  try { ledger = await openLedger({ config, token, fetch }); } catch (e) {
    print("❌ " + (e instanceof Refused ? e.message : "도구 오류"));
    return false;
  }
  print("연습용 장부를 찾았다: " + DB_NAME);
  const r = await measureLogin({ name, hidden, print, sleep, ...(open && { open }), use: async (who, Stop) => {
    // 바깥 갈래의 오류는 「도구 오류」 한 마디가 된다. 우리가 정한 글만 까닭으로 내보낸다.
    try { return await ledger.put(name, who); } catch (e) { throw new Stop(e instanceof Refused ? e.message : "장부에 넣다가 멈췄다"); }
  } });
  if (r.complete) print("✅ 연습용 장부에 내 줄이 하나 있다. 이제 연습 주소에서 로그인해 보고, 다 재면 그 로그인 안에서 「계정 삭제」로 지운다.");
  return r.complete;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = process.argv[2];
  if (process.argv.length !== 3 || !["kakao", "naver"].includes(name)) { console.log("사용법: node scripts/staging-self.mjs kakao | naver"); process.exit(2); }
  if (!process.stdin.isTTY || !process.stdout.isTTY) { console.log("사용자의 터미널에서 직접 돌려 주세요."); process.exit(2); }
  const root = new URL("../", import.meta.url);
  const config = JSON.parse(readFileSync(new URL("wrangler.jsonc", root), "utf8").replace(/^\s*\/\/.*$/gm, ""));
  let token;
  try { token = JSON.parse(execFileSync("npx", ["wrangler", "auth", "token", "--json"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).token; } catch { /* 아래 */ }
  if (typeof token !== "string" || !token) { console.log("❌ Cloudflare 열쇠를 못 읽었다 — 먼저 npx wrangler login 을 해 주세요."); process.exit(1); }
  process.exit(await main({ name, config, token, hidden: hiddenInput(), print: console.log, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }) ? 0 : 1);
}
