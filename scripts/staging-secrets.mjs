// 연습용 가게(Pages 미리보기)에 넣을 비밀값을 무작위로 만들어 등록한다 — `node scripts/staging-secrets.mjs`
//
// 비유: 연습용 가게의 열쇠를 새로 깎아 곧바로 자물쇠에 건다. 깎은 모양은 아무도 보지 않는다.
// ⛔ **사용자가 직접 친다**(비밀값 등록). 값은 화면 · 명령 인자 · 저장소에 남지 않고 표준입력으로만 건너간다.
// ⛔ 이 명령은 환경을 빼면 **운영에 등록한다** — 그래서 `preview` 를 코드에 박고, 운영 목록이 안 바뀐 것을 끝에 확인한다.
// 하나만 파일로 남긴다: 준비 창구를 들여다볼 `READY_KEY`(집 폴더 · 나만 읽기). 연습용이라 운영 문은 못 연다.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const NAMES = ["READY_KEY", "RL_KEY", "STATE_KEY", "SIGNUP_STATE_KEY", "TOMBSTONE_KEY", "DELETION_KEY", "SESSION_ENVELOPE_KEY"];
export const READY_FILE = path.join(homedir(), "shhh-backup", "staging-ready.header");
const wrangler = (args, input) => spawnSync("npx", ["wrangler", "pages", "secret", ...args, "--project-name", "shhh-app"],
  { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });

export function main({ run = wrangler, save, say = console.log } = {}) {
  const list = (env) => {
    const r = run(["list", "--env", env]);
    // 이 문장이 없으면 답을 못 읽은 것이다 — 「없다」로 읽지 않는다.
    if (r.status !== 0 || !r.stdout.includes(`The "${env}" environment`)) throw new Error(`${env} 의 비밀값 이름을 못 읽었다(로그인돼 있나: npx wrangler whoami)`);
    return [...r.stdout.matchAll(/^\s*- (\w+): /gm)].map((m) => m[1]).sort();
  };
  const live = list("production"), before = list("preview");
  const all = (names) => names.join() === [...NAMES].sort().join();
  if (all(before)) return say("이미 다 등록돼 있다 — 할 일이 없다: " + before.join(" "));
  if (before.length) throw new Error("연습용 가게에 이미 비밀값이 있다: " + before.join(" ") + " — 덮어쓰지 않고 멈춘다");
  const values = Object.fromEntries(NAMES.map((n) => [n, randomBytes(32).toString("base64url")]));
  // 먼저 적는다 — 등록한 뒤 못 적으면 그 값을 다시 알 길이 없다. 앞 회차가 끊겨 남은 파일은 덮어쓴다: 여기까지 왔으면
  // 연습용 가게가 비어 있으니 그 값은 등록된 적이 없다. 등록은 요청 하나라 반만 들어가지 않는다 — 끊겼으면 그냥 다시 친다.
  save(`X-Ready-Key: ${values.READY_KEY}\n`);
  const r = run(["bulk", "--env", "preview"], JSON.stringify(values));
  const after = list("preview");
  if (r.status !== 0 || !all(after)) throw new Error("등록이 끝나지 않았다. 지금 있는 이름: " + (after.join(" ") || "없음"));
  if (list("production").join() !== live.join()) throw new Error("⛔ 운영의 비밀값 이름이 바뀌었다 — 멈추고 알려 주세요");
  say(`✅ 연습용 가게에만 ${after.length}개 등록했다: ${after.join(" ")}\n   운영은 그대로다: ${live.join(" ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main({ save: (text) => { mkdirSync(path.dirname(READY_FILE), { recursive: true, mode: 0o700 }); writeFileSync(READY_FILE, text, { mode: 0o600 }); } });
  } catch (e) { console.log("❌ " + e.message); process.exit(1); }
}
