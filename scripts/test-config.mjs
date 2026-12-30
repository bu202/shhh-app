// 설정·바인딩·시크릿 **계약** 검사. `node scripts/test-config.mjs`
//
// 왜 필요한가(2026-08-19 실측): 코드가 요구하는 것과 설정·문서가 말하는 것이 **다섯 군데에서**
// 어긋나 있었다 —
//   ① `worker/cleanup/wrangler.jsonc` 가 없는 파일 `docs/OPS_RUNBOOK.md` 를 가리켰다
//   ② 그 설정에 `<TODO: … 채운다>` 가 **배포 가능한 자리**에 남아 있었다
//   ③ 루트 `wrangler.jsonc` 가 없는 파일 `worker/wrangler.jsonc` 를 가리켰다
//   ④ 필수가 된 시크릿 셋(`SIGNUP_STATE_KEY`·`TOMBSTONE_KEY`·`DELETION_KEY`)이 설정 파일
//      주석에도 `worker/SETUP.md` 에도 README 에도 없었다 — 그 목록만 보고 배포하면 그대로 빠진다
//   ⑤ `LEDGER` 바인딩이 필수가 됐는데 어느 설정에도 없고, 어디에 적어야 하는지도 안 적혀 있었다
//
// 사람이 세는 목록은 반드시 낡는다. 그래서 **개수를 세지 않고 코드에서 읽는다.**
//
// ⚠️ 이것은 런타임 테스트가 아니다. 「배포하면 도는가」가 아니라 「코드가 요구하는 것이
//    설정과 문서에 다 적혀 있는가」만 본다.

import assert from "node:assert";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import "./_workers-shim.mjs";
import { expectedShape, LEDGER_BEFORE } from "./rebuild.mjs";
import { makeNote, idvSubjectHash, sealBirthdate, sealProviderKey, GATE6, IDV_KEY_VERSION, TOMBSTONE_KEY_VERSION } from "../worker/note.js";
import { DELETION_KEY_VERSION } from "../worker/ledger.js";

const R = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const has = (f) => existsSync(new URL("../" + f, import.meta.url));
let n = 0;
const t = (m) => { n++; return m; };

// jsonc → json. **줄 전체가 주석인 줄만** 지운다 — 값 뒤에 붙은 `//` 는 건드리지 않는다.
// (건드리면 `"https://…"` 같은 값이 잘린다. 값 뒤 주석이 있으면 아래 JSON.parse 가 던지고,
//  그건 「설정 파일이 이 검사기가 읽을 수 있는 모양이 아니다」라는 정확한 실패다.)
const parse = (f) => JSON.parse(R(f).replace(/^\s*\/\/.*$/gm, ""));

const ROOT = "wrangler.jsonc";
const CLEANUP_TEMPLATE = "worker/cleanup/wrangler.example.jsonc";
const CLEANUP_REAL = "worker/cleanup/wrangler.jsonc";
const RUNBOOK = "docs/OPS_RUNBOOK.md";
// OAuth 재승인 순서서. **`/api/ready` 200 을 만드는 순서를 적은 문서**라, 코드가 요구하는
// 이름이 하나라도 빠지면 그 순서만 밟은 사람은 200 을 못 본다(2026-08-25 · 결함 D).
const OAUTH_RUNBOOK = "docs/OAUTH_REAPPROVAL_RUNBOOK.md";

// ══ 0. 시험 파일이 전부 `npm test` 목록에 있나 ══════════════════════════
// 2026-12-23: 새 시험(test-leave)이 목록에서 빠져 CI 가 한 번도 돌리지 않는 채로 커밋됐다. 파일이 원본이다.
{
  const listed = JSON.parse(R("package.json")).scripts.test.match(/^for t in ([a-z0-9 -]+); do/)[1].split(" ").sort();
  const files = readdirSync(new URL(".", import.meta.url)).map((f) => (f.match(/^test-(.+)\.mjs$/) || [])[1]).filter(Boolean).sort();
  assert.deepEqual(listed, files, t("npm test 목록과 scripts/test-*.mjs 가 다르다 — CI 가 안 도는 시험이 생긴다"));
}

// ══ 1. 설정이 가리키는 파일이 실제로 있나 ════════════════════════════════
// 없는 파일을 가리키는 설정은 다음 사람에게 「어딘가 다른 설정이 있다」는 착각을 만든다.
{
  const CONFIGS = [ROOT, CLEANUP_TEMPLATE, ...(has(CLEANUP_REAL) ? [CLEANUP_REAL] : [])];
  const generated = new Set(R(".gitignore").split("\n")
    .map((ln) => ln.trim()).filter((ln) => ln && !ln.startsWith("#")).map((ln) => ln.replace(/\/$/, "")));
  // 주석까지 포함해 **파일처럼 생긴 문자열**을 전부 훑는다.
  const PATHLIKE = /(?:^|[\s`'"(])((?:docs|worker|scripts|migrations|migrations-ledger|policies|js|css)\/[A-Za-z0-9_.\-/]+\.[a-z]+)/g;
  for (const f of CONFIGS) {
    const seen = new Set();
    for (const m of R(f).matchAll(PATHLIKE)) seen.add(m[1]);
    assert.ok(seen.size > 0, t(`${f} 에서 참조 경로를 하나도 못 찾았다 — 검사기가 낡았다`));
    for (const ref of seen) {
      // `.gitignore` 에 있는 것은 **만들어지는 파일**이라 없는 것이 정상이다(정리 Worker 의
      // 실제 설정 · dist). 없는 파일과 만들 파일을 같은 실패로 세면 절차서를 못 쓴다.
      if (generated.has(ref)) continue;
      assert.ok(has(ref), t(`${f} 가 없는 파일 ${ref} 를 가리킨다`));
    }
  }
  // `main` 은 설정 파일 기준 상대경로다.
  assert.ok(has("worker/cleanup/" + parse(CLEANUP_TEMPLATE).main),
    t("정리 Worker 설정의 main 이 없는 파일을 가리킨다"));
  // 루트 설정의 산출물 디렉터리는 빌드가 만드는 그 이름이어야 한다.
  const build = R("scripts/build.mjs");
  assert.equal(parse(ROOT).pages_build_output_dir, "dist",
    t("pages_build_output_dir 이 dist 가 아니다"));
  assert.ok(/["']dist["']|\/dist/.test(build), t("scripts/build.mjs 가 dist 를 만들지 않는다"));
}

// ══ 2. 배포 가능한 설정에 placeholder 가 없나 ════════════════════════════
// 템플릿에는 있어야 하고, 배포되는 파일에는 없어야 한다. 파일로 갈라 둔 이유가 그것이다.
{
  const PLACEHOLDER = /<TODO|TODO:|PLACEHOLDER|<채운다|<여기에|XXXX/i;
  assert.ok(PLACEHOLDER.test(R(CLEANUP_TEMPLATE)),
    t("템플릿에 placeholder 가 없다 — 실제 id 가 커밋된 것 아닌가"));
  assert.ok(!PLACEHOLDER.test(R(ROOT)), t("루트 wrangler.jsonc 에 placeholder 가 있다"));
  if (has(CLEANUP_REAL)) {
    assert.ok(!PLACEHOLDER.test(R(CLEANUP_REAL)),
      t("정리 Worker 의 실제 설정에 placeholder 가 남아 있다 — 배포하면 첫 질의에서 터진다"));
    for (const d of parse(CLEANUP_REAL).d1_databases) {
      assert.match(d.database_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        t(`정리 Worker 의 ${d.binding} database_id 가 UUID 모양이 아니다`));
    }
  }
  // 실제 설정은 저장소에 두지 않는다(있어도 되지만 커밋되면 안 된다).
  assert.match(R(".gitignore"), /worker\/cleanup\/wrangler\.jsonc/,
    t(".gitignore 에 정리 Worker 의 실제 설정이 없다 — 실제 id 가 커밋될 수 있다"));
}

// ══ 2-b. 관리자 웹 템플릿 — 코드가 읽는 이름이 다 적혀 있고, 공개 주소가 저절로 안 생기나 ══
{
  const T = "worker/admin/wrangler.example.jsonc", text = R(T), conf = parse(T);
  assert.ok(has("worker/admin/" + conf.main), t("관리자 웹 설정의 main 이 없는 파일을 가리킨다"));
  assert.equal(conf.workers_dev === false && conf.preview_urls === false, true, t("관리자 웹에 문지기를 비껴 가는 주소가 생긴다"));
  assert.match(R(".gitignore"), /worker\/admin\/wrangler\.jsonc/, t(".gitignore 에 관리자 웹의 실제 설정이 없다"));
  const names = new Set(["BIRTHDATE_KEY", "DELETION_KEY", "APP_ORIGIN"]);   // note.js · ledger.js 를 거쳐 쓰는 것
  for (const f of ["access", "index", "members", "record", "state"])
    for (const m of R(`worker/admin/${f}.js`).matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)) names.add(m[1]);
  assert.ok(names.size >= 8, t("관리자 웹이 읽는 설정 이름을 못 찾았다 — 검사기가 낡았다"));
  assert.deepEqual([...names].filter((x) => !text.includes(x)), [], t("관리자 웹 템플릿에 빠진 설정 이름이 있다"));
  assert.equal(conf.vars.APP_ORIGIN, parse(ROOT).vars.APP_ORIGIN, t("관리자 웹의 APP_ORIGIN 이 앱과 다르다 — 생년월일이 안 열린다"));
}

// ══ 3. 정리 Worker 설정이 코드가 요구하는 것을 다 갖췄나 ═════════════════
{
  const cfg = parse(CLEANUP_TEMPLATE);
  const src = R("worker/cleanup/index.js");
  // 코드가 실제로 쓰는 바인딩을 **코드에서** 읽는다(`env[binding]` 로 부르므로 JOBS 표에서).
  const used = new Set([...src.matchAll(/"(DB|LEDGER)"/g)].map((m) => m[1]));
  assert.ok(used.has("DB") && used.has("LEDGER"),
    t("정리 Worker 코드에서 바인딩 이름을 못 찾았다 — 검사기가 낡았다"));
  const bound = new Set(cfg.d1_databases.map((d) => d.binding));
  for (const b of used) assert.ok(bound.has(b), t(`정리 Worker 설정에 ${b} 바인딩이 없다`));
  // cron 이 없으면 이 Worker 는 아무 일도 하지 않는다(fetch 핸들러가 없다).
  assert.ok(cfg.triggers && cfg.triggers.crons && cfg.triggers.crons.length,
    t("정리 Worker 설정에 cron 이 없다 — 배포해도 아무것도 안 돈다"));
  // ⛔ 열린 HTTP 주소를 만들지 않는다. 기본값이 true 라 **적어야** 닫힌다.
  assert.equal(cfg.workers_dev, false, t("workers_dev 가 false 가 아니다 — 배포하면 인터넷에 열린다"));
  assert.ok(!cfg.routes && !cfg.route, t("정리 Worker 에 route 가 있다 — HTTP 로 열린다"));
  assert.ok(!/export default[\s\S]{0,400}async fetch/.test(src),
    t("정리 Worker 에 fetch 핸들러가 생겼다 — 상태가 인터넷에 열린다"));
}

// ══ 4. 코드가 요구하는 env 이름이 설정·문서에 다 적혀 있나 ═══════════════
//
// **개수를 세지 않는다.** 코드에서 `env.X` 를 전부 긁어 분류하고, 각각이 어디에 적혀 있어야
// 하는지를 본다. 코드가 새 값을 요구하는데 문서를 안 고치면 여기서 실패한다.
{
  const CODE = ["worker/index.js", "worker/ledger.js", "worker/ops.js", "worker/cleanup/index.js", "worker/note.js", "worker/leave.js"];
  const names = new Set();
  for (const f of CODE) {
    for (const m of R(f).matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)) names.add(m[1]);
    // `env[binding]` 처럼 간접 참조하는 자리(정리 Worker 의 JOBS)도 이름은 문자열로 있다.
  }
  assert.ok(names.size >= 10, t(`코드에서 env 이름을 ${names.size}개만 찾았다 — 검사기가 낡았다`));

  // 바인딩(설정 파일에 적는다) vs 시크릿·변수(대시보드/CLI 로 넣는다).
  // ⚠️ `BACKUPS` 는 **정리 Worker 의 R2 바인딩**이다(2026-08-27 · 위협 85). 백업 inventory 를
  //    자동으로 맞추려면 R2 에 「그 객체가 아직 있나」를 물어야 하고, Worker 안에서는
  //    REST API 가 아니라 바인딩으로 묻는다(공식 Workers best practices).
  const BINDINGS = new Set(["DB", "LEDGER", "KV", "RL", "BACKUPS"]);
  // ⚠️ `EDGE_GUARD` 는 **운영자가 선언하는 값**이라 vars 다(2026-08-22 · 위협 55). 값이 없으면
  //    계정 라우트가 닫힌다 — 그것이 지금 상태이고, 그래서 「없어도 된다」가 아니라
  //    「없다는 사실이 문서에 적혀 있어야 한다」다. 아래 6-b 가 값까지 검사한다.
  // ⚠️ `TURNSTILE_SITE_KEY` 는 **공개 값**이다(브라우저에 박히도록 설계된 값). 비밀은
  //    `TURNSTILE_SECRET` 쪽이라 그쪽만 시크릿으로 검사한다.
  // ⚠️ `D1_PLAN` 도 **운영자가 선언하는 값**이다(2026-08-26 · H4). 삭제 표식을 얼마나
  //    들고 있어야 하는지가 요금제의 Time Travel 창에서 나오는데, 코드는 그 요금제를
  //    알 방법이 없다. 모르면 **가장 긴 창(30일)** 으로 떨어지므로 빠뜨려도 안전한
  //    방향이지만, 빠뜨렸다는 사실은 문서에 적혀 있어야 한다.
  const VARS = new Set(["APP_ORIGIN", "EDGE_GUARD", "TURNSTILE_SITE_KEY", "D1_PLAN"]);
  // **로컬 전용 스위치.** 문서 셋에는 적혀 있어야 하고(있는 줄 모르면 아무도 못 쓴다),
  // **배포 가능한 설정 파일에는 절대 없어야 한다** — 있으면 남용 방어 없이 계정 라우트가
  // 열린 채로 배포된다(위협 50). 그래서 시크릿과 **다르게** 검사한다.
  const LOCAL_ONLY = new Set(["DEV_RATE_LIMIT"]);
  // 제공자 자격증명은 `env[provider.toUpperCase() + "_ID"]` 로 만들어져 정규식에 안 잡힌다.
  // 그건 `worker/index.js` 의 `creds()` 가 원본이므로 여기서 이름을 만들어 함께 검사한다.
  const providers = [...R("worker/index.js").matchAll(/^  (kakao|naver|google): \{$/gm)].map((m) => m[1]);
  assert.equal(providers.length, 3, t("제공자 목록을 못 읽었다 — 검사기가 낡았다"));
  for (const p of providers) { names.add(p.toUpperCase() + "_ID"); names.add(p.toUpperCase() + "_SECRET"); }

  const secrets = [...names].filter((x) => !BINDINGS.has(x) && !VARS.has(x) && !LOCAL_ONLY.has(x)).sort();
  // 문서 다섯이 같은 말을 해야 한다. 하나라도 빠지면 그 문서만 보고 배포한 사람이 빠뜨린다.
  // ⚠️ `OAUTH_RUNBOOK` 이 2026-08-25 에 들어왔다 — 그전까지 그 문서는 「새 시크릿 3개」만
  //    적고 있었고, 그 순서만 밟아서는 `/api/ready` 가 **절대 200 이 되지 않았다**(결함 D).
  const DOCS = ["README.md", "worker/SETUP.md", RUNBOOK, OAUTH_RUNBOOK, ROOT];
  for (const s of secrets) {
    for (const d of DOCS) {
      assert.ok(R(d).includes(s), t(`${d} 에 ${s} 가 없다 — 코드는 이 값을 요구한다`));
    }
  }
  // 선언 변수도 같다. 이름만 코드에 있고 문서에 없으면 아무도 켤 줄 모른다.
  for (const v of ["EDGE_GUARD", "TURNSTILE_SITE_KEY", "D1_PLAN"]) {
    for (const d of DOCS) assert.ok(R(d).includes(v), t(`${d} 에 ${v} 설명이 없다 — 코드가 이 이름으로 계정 라우트를 연다`));
  }
  // 로컬 전용 스위치: 문서 셋에는 있고, **배포 가능한 설정 둘에는 없다.**
  for (const v of LOCAL_ONLY) {
    for (const d of ["README.md", "worker/SETUP.md", RUNBOOK]) {
      assert.ok(R(d).includes(v), t(`${d} 에 ${v} 설명이 없다 — 코드가 이 이름으로 라우트를 연다`));
    }
    for (const c of [ROOT, CLEANUP_TEMPLATE, ...(has(CLEANUP_REAL) ? [CLEANUP_REAL] : [])]) {
      assert.ok(!new RegExp(`"${v}"\\s*:`).test(R(c)),
        t(`${c} 에 ${v} 가 설정값으로 들어 있다 — 남용 방어 없이 계정 라우트가 열린 채 배포된다`));
    }
  }
  // 바인딩도 같다. `RL` 은 지금 코드에서 「있으면 쓴다」라 필수가 아니다(주석이 그렇게 말한다).
  for (const b of ["DB", "LEDGER", "BACKUPS"]) {
    assert.ok(R(RUNBOOK).includes(b), t(`${RUNBOOK} 에 ${b} 바인딩이 없다`));
  }
  // 정리 Worker 가 R2 를 쓰면 **그 설정 템플릿에 바인딩이 적혀 있어야 한다** — 없으면
  // 배포한 사람은 매 회차 실패를 보고서야 알게 된다.
  assert.ok(R(CLEANUP_TEMPLATE).includes("BACKUPS"),
    t(`${CLEANUP_TEMPLATE} 에 BACKUPS(R2) 바인딩이 없다 — 코드가 그 이름으로 inventory 를 맞춘다`));
  // 문서에만 있고 코드가 안 쓰는 이름은 반대 방향의 거짓이다(낡은 시크릿을 계속 넣게 된다).
  for (const stale of ["MASTER_CODE", "SESSION_KEY"]) {
    for (const d of DOCS) {
      assert.ok(!new RegExp(`\\b${stale}\\b`).test(R(d)) || /지웠|없앴|옛/.test(R(d)),
        t(`${d} 가 코드에 없는 ${stale} 를 아직 요구한다`));
    }
  }
}

// ══ 4-b. 제공자 검수 자료가 **코드가 만드는 복귀 주소**를 그대로 적었나 ══
//
// 왜(2026-08-25 · 결함 D·F): 콘솔에 등록하는 Redirect URI 는 돌아갈 주소 지도(`RETURN_MAPS`)가 만드는 문자열과
// **한 글자도 다르면 안 된다** — 다르면 제공자가 거부한다(카카오 `KOE006`). 그 문자열의
// 원본이 `APP_URL` 에서 `APP_ORIGIN` 파생으로 바뀌었으므로, 두 벌이 갈리는지 여기서 잰다.
// ⚠️ **비밀값 목록을 이 문서들에 요구하지 않는다.** 여기는 「남의 콘솔에 무엇을 넣나」이고,
//    우리 시크릿 이름을 적으면 제출 자료가 그만큼 새는 쪽으로 나빠진다.
{
  const origin = JSON.parse(R(ROOT).replace(/^\s*\/\/.*$/gm, "")).vars.APP_ORIGIN;
  assert.ok(/^https:\/\/[^/?#]+$/.test(origin),
    t(`wrangler.jsonc 의 APP_ORIGIN 이 origin 모양이 아니다: ${origin} — appOrigin() 이 거부한다`));

  // 네이버만 앱 주소로 돌아온다(`P.naver.viaApp`). 나머지는 `<origin>/api/cb/<이름>` 이다.
  const EXPECT = [
    ["brand/NAVER-REVIEW.md", origin + "/"],
    ["brand/KAKAO-REVIEW.md", origin + "/api/cb/kakao"],
  ];
  for (const [doc, uri] of EXPECT)
    assert.ok(R(doc).includes(uri),
      t(`${doc} 에 코드가 만드는 복귀 주소(${uri})가 없다 — 콘솔에 옛 값을 넣게 된다`));

  // 폐지된 이름을 다시 요구하지 않는다. 여기 남으면 「wrangler.jsonc 에 APP_URL 도 넣어라」가 된다.
  for (const d of [...EXPECT.map(([x]) => x), "worker/SETUP.md", RUNBOOK, OAUTH_RUNBOOK,
                   "README.md", "docs/SECURITY_RELEASE_CHECKLIST.md", ROOT]) {
    const src = R(d);
    for (const ln of src.split("\n")) {
      if (!ln.includes("APP_URL")) continue;
      assert.ok(/폐지|없앴|지웠|파생|예전|옛/.test(ln),
        t(`${d} 가 폐지된 APP_URL 을 아직 요구한다: ${ln.trim().slice(0, 80)}`));
    }
  }

  // 카카오 비즈앱 필요 여부를 **어느 문서도 단정하지 않는다**(2026-08-25 정정).
  // 공식 자료로 확정한 적이 없고, brand/KAKAO-REVIEW.md 는 「확인 필요」로 두고 있었다.
  for (const d of ["worker/SETUP.md", "brand/KAKAO-REVIEW.md", OAUTH_RUNBOOK]) {
    const src = R(d);
    assert.ok(!/비즈\s*앱?\s*전환[도은는]?[^.\n]{0,20}필요\s*(가\s*)?없다/.test(src)
              || /단정하지 않는다|정정/.test(src),
      t(`${d} 가 카카오 비즈앱이 필요 없다고 단정한다 — 공식 자료로 확정한 적이 없다`));
  }
}

// ══ 5. 필수 바인딩 없이 「배포 준비됨」으로 판정되지 않나 ═════════════════
//
// 루트 설정에 `LEDGER` 가 아직 없다 — 그건 **지금 사실**이고, 그래서 이 저장소는 계정 기능을
// 열 수 있는 상태가 아니다. 둘 중 하나여야 한다:
//   ① 설정에 `LEDGER` 바인딩이 있고 UUID 모양이다(= 붙였다)
//   ② 없고, runbook 이 「배포 전 필수」로 표시해 두었다(= 안 붙였고 그걸 안다)
// 아무 표시 없이 없는 상태가 가장 나쁘다 — 다음 사람이 그대로 배포한다.
{
  const root = parse(ROOT);
  const ledger = (root.d1_databases || []).find((d) => d.binding === "LEDGER");
  if (ledger) {
    assert.match(ledger.database_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      t("루트 설정의 LEDGER database_id 가 UUID 모양이 아니다 — 가짜 id 는 첫 질의에서 터진다"));
  } else {
    assert.match(R(RUNBOOK), /<!-- 배포전필수: LEDGER 바인딩 -->/,
      t("LEDGER 바인딩이 없는데 runbook 이 그 사실을 표시하지 않는다"));
    assert.match(R(ROOT), /LEDGER[\s\S]{0,400}OPS_RUNBOOK/,
      t("루트 설정이 LEDGER 가 없다는 사실과 붙이는 곳을 말하지 않는다"));
  }
  // 주 D1 은 이미 있다. id 가 UUID 모양이 아니면 배포는 되고 첫 질의에서 터진다.
  const db = (root.d1_databases || []).find((d) => d.binding === "DB");
  assert.ok(db, t("루트 설정에 DB 바인딩이 없다"));
  assert.match(db.database_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    t("루트 설정의 DB database_id 가 UUID 모양이 아니다"));
  // 비밀값은 설정 파일에 적지 않는다(이 파일은 공개 레포에 올라간다).
  assert.ok(!root.vars || !Object.keys(root.vars).some((k) => /KEY|SECRET|TOKEN|PASS/i.test(k)),
    t("wrangler.jsonc 의 vars 에 비밀값처럼 생긴 이름이 있다"));
}

// ══ 5-b. 남용 방어 설정이 코드의 계약과 맞나 ═════════════════════════════
//
// 위협 53: 엣지 바인딩의 한도는 **설정의 `simple.limit`·`period`** 에 고정되고 `limit()` 인자는
// `key` 뿐이다(공식 문서 · wrangler 4.123 스키마). 그래서 바인딩 하나로 버킷 여섯의 서로 다른
// 한도를 낼 수 없다 — 우리 카운터가 그 숫자의 집행자이고, 엣지는 **볼류메트릭 사전 거름**이다.
// 사전 거름이 우리 버킷보다 좁으면 문서에 적힌 숫자가 거짓이 된다.
{
  const root = parse(ROOT);
  const src = R("worker/index.js");
  // `RL_MAX` 를 코드에서 읽는다 — 숫자를 여기 손으로 적으면 그 순간 낡는다.
  const m = /const RL_MAX = \{([^}]*)\}/.exec(src);
  assert.ok(m, t("worker/index.js 에서 RL_MAX 를 못 읽었다 — 검사기가 낡았다"));
  const maxes = [...m[1].matchAll(/:\s*(\d+)/g)].map((x) => +x[1]);
  assert.ok(maxes.length >= 6, t(`RL_MAX 에서 한도를 ${maxes.length}개만 읽었다 — 검사기가 낡았다`));
  const ourMax = Math.max(...maxes);

  const rls = root.ratelimits || [];
  for (const r of rls) {
    assert.equal(r.name, "RL", t(`엣지 리미터 바인딩 이름이 ${r.name} 이다 — 코드는 env.RL 을 본다`));
    assert.ok(r.simple && [10, 60].includes(r.simple.period),
      t("ratelimits 의 period 는 10 또는 60 만 된다(공식 스키마)"));
    // 창이 10초면 분당으로 환산해서 비교한다 — 우리 창은 60초다.
    const perMinute = r.simple.limit * (60 / r.simple.period);
    assert.ok(perMinute >= ourMax,
      t(`엣지 사전 거름(${perMinute}/분)이 우리 버킷 최대(${ourMax}/분)보다 좁다 — 문서의 버킷별 한도가 거짓이 된다`));
  }
  // 선언과 바인딩이 짝이 맞나. `ratelimit` 모드인데 바인딩이 없으면 배포해도 계정 라우트가 닫힌다.
  const guard = (root.vars || {}).EDGE_GUARD;
  if (guard !== undefined) {
    assert.ok(["waf", "ratelimit"].includes(guard),
      t(`EDGE_GUARD 가 "${guard}" 다 — 코드가 아는 모드는 waf·ratelimit 뿐이고 나머지는 none 이다`));
    if (guard === "ratelimit")
      assert.ok(rls.length, t("EDGE_GUARD 가 ratelimit 인데 ratelimits 바인딩이 없다 — 배포해도 계정 라우트가 닫힌다"));
    if (guard === "waf")
      assert.ok(!/\.pages\.dev/.test((root.vars || {}).APP_ORIGIN || ""),
        t("EDGE_GUARD 가 waf 인데 APP_ORIGIN 이 *.pages.dev 다 — 그 존에는 WAF 규칙을 못 건다"));
  } else {
    // 없는 것이 지금 사실이다. 그 사실이 runbook 에 적혀 있어야 다음 사람이 그대로 배포하지 않는다.
    assert.match(R(RUNBOOK), /지금 상태는 D|현 상태 유지|지금 상태.{0,20}D/,
      t("EDGE_GUARD 가 없는데 runbook 이 「지금 닫혀 있다」고 말하지 않는다"));
  }
}

// ══ 6. runbook 이 절차서로서 최소한을 갖췄나 ═════════════════════════════
// 「문서가 있다」와 「따라 할 수 있다」는 다른 말이다. 없으면 배포 날 멈춘다.
{
  const rb = R(RUNBOOK);
  for (const [re, what] of [
    [/wrangler d1 create shhh-ledger/, "ledger D1 생성 명령"],
    [/worker\/ledger-schema\.sql/, "ledger migration 적용"],
    [/migrations\/0005_policy_events_and_signup_states\.sql/, "주 D1 0005 적용"],
    [/pages secret put/, "시크릿 등록 명령"],
    [/pages deploy/, "앱 배포 명령"],
    [/wrangler deploy --config/, "정리 Worker 배포 명령"],
    [/\/api\/ready/, "배포 후 확인"],
    [/cleanup_runs/, "크론이 실제로 도는지 확인"],
    [/중단 기준|롤백/, "중간 실패 시 중단·롤백 기준"],
    [/Time Travel|복원/, "복원 금지 정책"],
    [/Access|deployment delete/, "옛 배포 정리"],
    [/observability/, "모니터링·로그"],
    [/원자|같은 배포/, "개인정보 문서와 코드의 공개 순서"],
    [/재승인/, "네이버·카카오 재승인 시점"],
    [/No-Go/, "출시 판정"],
  ]) assert.match(rb, re, t(`${RUNBOOK} 에 ${what} 가 없다`));
  // 값을 문서에 적지 않는다. 예시 키가 들어오면 그대로 쓰인다.
  assert.ok(!/[A-Za-z0-9+/]{40,}={0,2}/.test(rb.replace(/`[^`]*shhh-[^`]*`/g, "")),
    t(`${RUNBOOK} 에 비밀값처럼 생긴 긴 문자열이 있다`));
}

// ══ 7. 전환 순서 절(§19) 이 실제 공사 폴더와 맞나 · 미리보기가 운영 장부를 안 보나 ═════════════
{
  const rb = R(RUNBOOK), s19 = rb.slice(rb.indexOf("## 19. 전환 순서"));
  assert.ok(s19.startsWith("## 19."), t("전환 순서 절(§19)이 없다"));
  // 주 장부 — 아직 안 올린 공사(0005 부터)가 전부 이 절에 있고, 적힌 차례가 1차 → 2차다. 새 공사 파일을 더하고
  // 절차서를 안 고치면 여기서 진다.
  const files = readdirSync(new URL("../migrations/", import.meta.url)).filter((f) => f.endsWith(".sql")).sort()
    .filter((f) => Number(f.slice(0, 4)) >= 5);
  const at = files.map((f) => s19.indexOf("migrations/" + f));
  assert.ok(files.length >= 7 && at.every((x) => x > 0), t("전환 순서 절에 빠진 주 장부 공사: " + files.filter((_, i) => at[i] < 0)));
  assert.deepEqual([...at].sort((a, b) => a - b), at, t("전환 순서 절의 주 장부 공사 차례가 번호 차례와 다르다"));
  assert.ok(s19.indexOf("scripts/rebuild.mjs --backup") > at.at(-1), t("표 다시 짜기(0010)가 새 칸 더하기보다 앞에 적혔다"));
  // 별관 — 한꺼번에 올리므로, 다 올렸을 때 보여야 할 표 이름을 진짜 공사 파일에서 만들어 대조한다.
  const want = Object.keys((await expectedShape("../migrations-ledger/", LEDGER_BEFORE)).cols).sort().join(" ");
  assert.ok(rb.includes(want), t("절차서 §2 의 별관 표 이름이 공사 파일이 만드는 것과 다르다: " + want));
  // ⛔ 한꺼번에 올리는 명령은 사본과 승인의 경계를 넘는다 — 치는 명령으로 적지 않는다.
  assert.ok(!/^\s*npx wrangler d1 migrations apply/m.test(rb), t("절차서가 공사를 한꺼번에 올리는 명령을 적는다"));
  // 절이 부르는 스위치의 명령이 도구에 실제로 있고, 비어 있는 값의 이름이 코드에 그대로 있다.
  const ops = R("scripts/ops.mjs");
  for (const [, c] of s19.matchAll(/scripts\/ops\.mjs (\w+)/g)) assert.ok(ops.includes(`"${c}"`), t(`절차서가 없는 스위치 명령을 부른다: ${c}`));
  // 사본 도구는 스스로 셔터를 내린다 — 열린 상태에서만 시작한다. 적힌 차례가 내리기 → 비우기 → 연습 → 올리기 → 진짜 사본이어야 한다.
  const seq = ["ops.mjs close", "ops.mjs drain", "backup.mjs backup --dry-run", "ops.mjs open", "backup.mjs backup  "].map((c) => s19.indexOf("\nnode scripts/" + c));
  assert.ok(seq.every((x, i) => x > (i ? seq[i - 1] : 0)), t("절차서 §19-6 의 사본 차례가 도구와 어긋났다: " + seq));
  for (const name of ["REMOTE_ROLLBACK_PROVEN", "REBUILD_BARRIER_TTL_MS", "REBUILD_MAX_ROWS"]) assert.ok(s19.includes(name) && R("scripts/rebuild.mjs").includes("export const " + name), t(`재야 할 값 ${name} 의 이름이 어긋났다`));

  // 최상위에 `LEDGER` 를 붙이려면 미리보기가 **다른** 장부 둘을 먼저 가져야 한다.
  const split = (cfg) => {
    const ids = (c) => Object.fromEntries(((c && c.d1_databases) || []).map((d) => [d.binding, d.database_id]));
    const top = ids(cfg), pre = ids(cfg.env && cfg.env.preview);
    return !top.LEDGER || !!(pre.DB && pre.LEDGER && new Set([top.DB, top.LEDGER, pre.DB, pre.LEDGER]).size === 4);
  };
  const d = (a, b) => [{ binding: "DB", database_id: a }, ...(b ? [{ binding: "LEDGER", database_id: b }] : [])];
  assert.deepEqual([{ d1_databases: d("1") }, { d1_databases: d("1", "2") }, { d1_databases: d("1", "2"), env: { preview: { d1_databases: d("3") } } },
    { d1_databases: d("1", "2"), env: { preview: { d1_databases: d("1", "4") } } }, { d1_databases: d("1", "2"), env: { preview: { d1_databases: d("3", "4") } } }].map(split),
    [true, false, false, false, true], t("미리보기 장부 검사가 헛돈다"));
  assert.ok(split(parse(ROOT)), t("최상위에 LEDGER 가 있는데 미리보기 배포가 운영 장부를 본다 — env.preview 에 시험 장부 둘을 먼저 적는다(절차서 §19-2)"));

  // 연습용 가게와 연습용 크론은 **같은 연습 장부 한 쌍**을 보고, 운영의 장부 · 보관함 · KV 를 하나도 안 가리킨다.
  const pre = parse(ROOT).env.preview, stg = parse("worker/cleanup/wrangler.staging.jsonc"), live = parse(CLEANUP_TEMPLATE);
  assert.deepEqual(pre.d1_databases, stg.d1_databases, t("연습용 가게와 연습용 크론이 다른 장부를 본다"));
  for (const d of pre.d1_databases) assert.ok(/-staging$/.test(d.database_name) && !live.d1_databases.concat(parse(ROOT).d1_databases).some((x) => x.database_id === d.database_id || x.database_name === d.database_name), t(`연습용 설정이 운영 장부를 가리킨다: ${d.database_name}`));
  assert.ok(stg.r2_buckets.every((b) => /-staging$/.test(b.bucket_name)) && /-staging$/.test(stg.name) && pre.kv_namespaces.length === 0, t("연습용 설정이 운영의 보관함 · 이름 · KV 를 쓴다"));
  // 연습용 주소는 앱의 staging 빌드에 박힌 그 주소 하나다. 운영 도메인 아래라야 속도 제한 규칙이 걸린다.
  assert.deepEqual([pre.vars.APP_ORIGIN, pre.vars.EDGE_GUARD], ["https://staging.withshhh.com", "waf"], t("연습용 주소나 방어 선언이 정한 것과 다르다"));
  // 검색에서 빼는 표시는 연습용 주소에만 — 다른 자리에 붙으면 진짜 사이트가 검색에서 사라진다.
  const noindexAt = (f) => { let at = ""; return f.split("\n").flatMap((l) => { if (/^[^\s#]/.test(l)) at = l.trim(); return /^\s+X-Robots-Tag:/i.test(l) ? [at] : []; }); };
  assert.deepEqual(noindexAt("/*\n  A: b\n  X-Robots-Tag: noindex\n"), ["/*"], t("검색 표시 검사가 헛돈다"));
  assert.deepEqual(noindexAt(R("_headers")), [pre.vars.APP_ORIGIN + "/*"], t("검색에서 빼는 표시가 연습용 주소에만 있지 않다"));
  // 연습은 운영과 같은 모양이라야 뜻이 있다 — 다른 것은 이름 · 장부 · 보관함뿐이다.
  const shape = ({ name, d1_databases, r2_buckets, ...c }) => JSON.stringify([c, d1_databases.map((d) => d.binding), r2_buckets.map((b) => b.binding)]);
  assert.equal(shape(stg), shape(live), t("연습용 크론의 설정이 운영 템플릿과 다르다"));

  // 연습용 비밀값 등록 도구 — 등록 명령은 환경을 빼면 운영에 넣는다. 언제나 `preview` 이고, 값은 인자 · 화면에 없다.
  {
    const { main, NAMES } = await import("./staging-secrets.mjs");
    const go = (o = {}) => {
      const has = { production: ["RL_KEY"], preview: [...(o.preview || [])] }, calls = [], said = [], saved = [];
      const run = (args, input) => {
        calls.push(args); const env = args[args.indexOf("--env") + 1];
        if (args[0] === "bulk") { if (o.fail) return { status: 1, stdout: "" }; has[o.leak ? "production" : env].push(...Object.keys(JSON.parse(input))); calls.input = input; return { status: 0, stdout: "" }; }
        return { status: 0, stdout: o.mute ? "" : `The "${env}" environment of your Pages project\n` + has[env].map((n) => `  - ${n}: Value Encrypted\n`).join("") };
      };
      let err = null; try { main({ run, say: (m) => said.push(m), save: (x) => saved.push(x) }); } catch (e) { err = e.message; }
      return { err, calls, said: said.join(), saved };
    };
    const ok = go(), values = Object.values(JSON.parse(ok.calls.input));
    assert.equal(ok.err, null, t("연습용 비밀값 도구가 끝까지 못 갔다: " + ok.err));
    assert.ok(ok.calls.every((a) => a.includes("--env")) && ok.calls.filter((a) => a[0] === "bulk").every((a) => a[a.indexOf("--env") + 1] === "preview"), t("★ 연습용 비밀값을 운영에 등록한다"));
    assert.ok(new Set(values).size === NAMES.length && values.every((v) => Buffer.from(v, "base64url").length === 32 && !ok.said.includes(v) && !JSON.stringify(ok.calls.slice()).includes(v)), t("비밀값이 겹치거나 짧거나 화면 · 인자에 나온다"));
    assert.ok(ok.saved.length === 1 && ok.saved[0].includes(JSON.parse(ok.calls.input).READY_KEY), t("준비 창구의 열쇠를 안 남겼다"));
    for (const [o, why] of [[{ preview: ["RL_KEY"] }, /이미 비밀값/], [{ mute: true }, /못 읽었다/]]) { const r = go(o); assert.ok(why.test(r.err) && !r.calls.input && !r.saved.length, t("멈춰야 하는데 등록했다: " + r.err)); }
    const again = go({ preview: NAMES });
    assert.ok(again.err === null && !again.calls.input && !again.saved.length, t("다 등록된 뒤 다시 치면 새 열쇠로 덮어쓴다: " + again.err));
    for (const o of [{ fail: true }, { leak: true }]) assert.ok(go(o).err, t("등록이 어긋났는데 성공이라 한다"));
    for (const n of NAMES) assert.ok(R("docs/OPS_RUNBOOK.md").includes("`" + n + "`"), t(`절차서에 없는 비밀값을 등록한다: ${n}`));
  }

  // 비밀값끼리 대신 쓰지 않는다([R-DB-4]) — 하나가 없을 때 다른 것으로 때우는 문장이 0건.
  const all = ["worker/index.js", "worker/note.js", "worker/leave.js", "worker/ledger.js", "worker/ops.js", "worker/cleanup/index.js"].map(R).join("\n");
  const swap = /env\.\w*(?:KEY|SECRET)\b\s*(?:\|\||\?\?)\s*(?:\w+\.)?env\.\w*(?:KEY|SECRET)\b/;
  assert.ok(swap.test("env.BIRTHDATE_KEY || env.SIGNUP_NOTE_KEY") && !swap.test(all), t("비밀값 하나가 없을 때 다른 비밀값으로 때운다"));
  // 봉인 함수마다 **자기 열쇠만** 있고 다른 비밀값을 읽으면 던지는 환경을 준다 — 겸용이 생기면 여기서 던진다(검사 185).
  const only = (name) => new Proxy({ [name]: Buffer.alloc(32, 7).toString("base64url"), APP_ORIGIN: "https://app.test" }, { get(o, k) {
    if (typeof k === "string" && /(?:KEY|SECRET)$/.test(k) && k !== name) throw new Error(`${name} 의 일에 ${k} 를 읽었다`);
    return o[k];
  } });
  const g = "g".repeat(43);
  for (const [name, use] of [["SIGNUP_NOTE_KEY", (e) => makeNote(e, "kakao", { s: 4, u: "s", g, a: "a".repeat(43), pk: "k1.a.b" }, { noteMax: 8192 })],
      ["IDV_SUBJECT_KEY", (e) => idvSubjectHash(e, "di")], ["BIRTHDATE_KEY", (e) => sealBirthdate(e, "1999-01-01")],
      ["PROVIDER_TOKEN_KEY", (e) => sealProviderKey(e, "kakao", "tok")]])
    assert.ok(typeof await use(only(name)) === "string", t(`${name} 하나로 자기 일을 못 한다`));

  // 회사를 고르기 전에는 판 번호에 기관 이름이 없다([R-DB-1]). 주소를 적는 순간 이름도 함께 적게 한다.
  const named = (url, v) => !url || /^[a-z]+-v\d+$/.test(v);
  assert.deepEqual([named(null, "v1"), named("https://x", "v1"), named("https://x", "nice-v1")], [true, false, true], t("기관 이름 검사가 헛돈다"));
  assert.ok(named(GATE6.idvVerifyUrl, IDV_KEY_VERSION), t("본인확인 회사 주소가 있는데 요약의 판 번호에 기관 이름이 없다"));
  // 자물쇠(요약 · 표식 열쇠)를 가는 길은 아직 없다 — 옛 판 행 알림과 장벽 길이가 먼저다(설계서 §13 · `APP-2` · `APP-4`). 판만 올리는 것을 막는다.
  assert.deepEqual([IDV_KEY_VERSION.replace(/^[a-z]+-/, ""), TOMBSTONE_KEY_VERSION, DELETION_KEY_VERSION], ["v1", 1, 1],
    t("열쇠 판이 올라갔는데 자물쇠를 가는 절차가 없다 — 설계서 §13 의 두 줄을 먼저 끝낸다"));
  for (const k of ["SIGNUP_NOTE_KEY", "IDV_SUBJECT_KEY", "BIRTHDATE_KEY", "PROVIDER_TOKEN_KEY"])
    assert.ok(new RegExp(`\\| 시크릿 \\| [^|]*\`${k}\``).test(rb), t(`절차서 §1 의 비밀값 표에 ${k} 줄이 없다`));
}

console.log(`test-config: ${n}개 통과 — 설정이 가리키는 파일 실재 · 배포 설정에 placeholder 0건 · `
  + `정리 Worker 바인딩·cron·비공개 · 코드의 env 이름이 설정과 문서 5곳에 전부 등재 · `
  + `필수 바인딩 없이 배포 준비됨으로 안 읽힘 · runbook 필수 절차 15종 · 제공자 검수 자료의 복귀 주소 = RETURN_MAPS · 폐지된 APP_URL 요구 0건 · 카카오 비즈앱 단정 0건`);
