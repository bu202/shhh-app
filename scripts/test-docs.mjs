// 문서 일관성 검사. `node scripts/test-docs.mjs`
//
// **이것은 런타임 테스트가 아니다.** 4단계 기능이 도는지 재지 않는다 —
// 문서끼리 서로 다른 말을 하는지, 죽은 참조가 있는지, 이미 틀렸다고 판정한 문구가
// 되살아났는지만 본다. 그 구분을 흐리지 않으려고 파일을 따로 뒀다.
//
// 왜 필요한가: 2·3·4판이 각각 "완료"를 선언했고 그때마다 다음 재감사가
// **한 절을 고치고 다른 절의 반대 문장을 남긴 것**을 찾았다. 사람이 기억해서
// grep 하는 방식은 잊으면 그만이다. 어기면 `npm test` 가 실패하게 만든다.

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { execSync } from "node:child_process";

const R = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
let fails = 0, mark = 0;
const bad = (msg) => { console.error("  ✗ " + msg); fails++; };
// 직전 검사에서 실패가 늘었으면 "통과"라고 찍지 않는다.
const ok = (msg) => { if (fails === mark) console.log("  ✓ " + msg); mark = fails; };

const STAGE3 = "docs/STAGE3_SIGNUP_SECURITY_DESIGN.md";
const PACKET = "docs/PRIVACY_LEGAL_REVIEW_PACKET.md";
const STAGE2 = "docs/STAGE2_ACCOUNT_PRIVACY_DECISIONS.md";
// ⚠️ **`docs/OPS_RUNBOOK.md` 가 2026-08-22 까지 이 목록에 없었다.** 원격 작업의 절차 원본인데
//    낡은 문구·죽은 § 참조·원격 반영 과장 어느 검사도 그 파일을 읽지 않았다 — 실제로
//    「원격은 아무것도 하지 않았다」가 배포 뒤에도 그대로 남아 있었고 test-docs 는 통과했다.
const DOCS = [STAGE3, PACKET, STAGE2, "CLAUDE.md", "docs/HANDOFF.md",
              "docs/SECURITY_RELEASE_CHECKLIST.md", "docs/OPS_RUNBOOK.md", "privacy.html"];

for (const f of DOCS) if (!existsSync(new URL("../" + f, import.meta.url))) { bad(`파일 없음: ${f}`); }
if (fails) { console.error("test-docs: 실패"); process.exit(1); }

// ── 현재 production 배포는 **한 곳에서 파생한다** (2026-08-24) ─────────────
// 재현: 배포 ID `19e69dee` 가 검사 코드 다섯 자리에 손으로 박혀 있었고, 2026-08-24 에 새 배포를
// 올리자 그 다섯이 **한꺼번에 낡았다** — 검사가 「지금 라이브」가 아니라 「그날 라이브」를 강제한다.
// 배포 ID 는 계산해서 알 수 없으니, **원본을 한 곳으로 정하고** 나머지는 거기서 읽는다:
// `CLAUDE.md` 의 「현재 라이브」 블록이다. 다음 배포에서는 그 한 줄만 고치면 된다.
const LIVE = (() => {
  const m = R("CLAUDE.md").match(/-\s*\*\*배포 `([0-9a-f]{8})`\*\*\s*—\s*Production[^\n]*source\s*\*\*`([0-9a-f]{7,40})`\*\*/);
  if (!m) { bad("CLAUDE.md 「현재 라이브」에서 production 배포 ID·source 를 못 읽었다 — 그 줄의 모양이 바뀌었다"); return null; }
  // preview 도 같은 블록이 원본이다 — 현재 상태 블록이 옛 preview 를 적으면 검사 29 가 잡는다.
// ⚠️ 줄바꿈을 허용한다 — 문단이 줄 끝에서 접히면 못 읽었고, 그러면 검사 29 가 preview 를
//    「낡은 배포」라 부르는 **엉뚱한 곳을 가리키는 오류**를 냈다(2026-09-03).
  const pv = R("CLAUDE.md").match(/preview 는\s+\*\*`([0-9a-f]{8})`\*\*/);
  // **배포 날짜**도 원본에서 읽는다. 검사 30 이 「그 수정이 배포보다 앞인가」를 가리는 데 쓴다 —
  // 배포 뒤에 새로 고친 것은 「로컬 완료 · 배포 안 함」이 **참**이다.
  const dt = R("CLAUDE.md").match(/\*\*현재 라이브 \((\d{4}-\d{2}-\d{2}) 배포/);
  if (!dt) bad("CLAUDE.md 「현재 라이브」 제목에서 배포 날짜를 못 읽었다 — 그 줄의 모양이 바뀌었다");
  return { deploy: m[1], source: m[2], preview: pv ? pv[1] : null, date: dt ? dt[1] : null };
})();
if (!LIVE) { console.error("test-docs: 실패"); process.exit(1); }
const RE_LIVE = new RegExp(LIVE.deploy);

// ── 1. 이미 틀렸다고 판정한 문구가 되살아나지 않았나 ──────────────────────
//
// ⚠️ **과거 오류를 설명하는 문장은 정상이다.** "4판까지 ~라고 적었다. 틀렸다" 같은 서술은
//    기록으로 남겨야 한다. 그래서 **금지 문구가 정정 맥락 안에 있으면 통과**시킨다 —
//    같은 줄이나 바로 앞뒤 줄에 정정 표시(틀렸다/정정/판에서/⚠️/⛔)가 있으면 설명으로 본다.
const FORBIDDEN = [
  ["가능한 한 같은", "필수 원자성을 재량으로 낮춘다 (R5)"],
  ["가능하면 원자", "같음"],
  ["언젠가 치운다", "보유기간에 정리 수단이 없다는 뜻이다 (§10-5-2)"],
  ["최소한 탐지", "탐지는 복원 허용 근거가 아니다 (§10-8-1 D11)"],
  ["수행된 적 없", "현재 비활성 ≠ 과거에도 없었음 (패킷 §2 앞머리)"],
  ["서비스 전용 값이라", "제공자 ID 를 셋으로 일반화할 근거가 없다 (패킷 §2-3)"],
  ["앱마다 다른 값이라", "같음"],
  ["L1~L7 은", "법률 질문 범위가 낡았다"],
  ["L1~L11", "같음"],
  ["L1~L12", "같음"],
  ["복원 9단계", "ledger 는 제자리 복원하지 않는다 (§10-6-0)"],
  // 4단계가 로컬로 끝난 뒤 낡아진 문구들(2026-08-18).
  ["CASCADE 임시 유지", "CASCADE 는 2026-08-18 에 확정됐다 (프로젝트 결정 B)"],
  ["migration 생성 금지", "0005 를 만들었다"],
  ["코드 0줄", "4단계는 로컬 구현이 끝났다"],
  ["4단계 착수 조건", "착수 조건은 2026-08-18 에 해소됐다 — 남은 것은 원격 반영이다"],
  ["법률 검토까지 보류", "법률 검토는 착수 게이트에서 제외됐다 (프로젝트 결정 E)"],
  ["privacy/accepted", "처리 근거가 계약 이행이라 privacy 는 presented 다"],
  ["xborder/accepted", "국외 처리위탁·보관은 제28조의8 제1항 제3호를 근거로 삼는다"],
  // 7판(2026-08-19 독립 재감사)이 뒤집은 문장들. 전부 **한 번 검토를 통과했던** 표현이다.
  ["요청당 정확히 둘", "요청 수가 무제한이면 요청당 상수는 상한이 아니다 (위협 47)"],
  ["대상이 늘어나지 줄지", "틀린 mark 함수는 대상을 **줄인다** — 그래서 인자를 없앴다 (위협 44)"],
  ["읽기는 안 센다", "인증이 필요한 읽기도 `read` 버킷으로 센다 (위협 47)"],
  ["세는 단위는 사람이다", "리미터는 인증보다 먼저 돌아 IP 로 센다 (위협 47)"],
  // 9판(2026-08-22 남용 방어 재감사)이 뒤집은 문장들. 넷 다 **8판이 검토를 통과시킨** 표현이다.
  ["D1 이 탈 일이 없다", "공개 `/ready` 는 방어와 무관하게 두 DB 를 조회한다 (위협 56)"],
  ["엣지가 센다", "버킷별 한도의 집행자는 우리 카운터 하나다 (위협 53)"],
  ["분산 공격을 막", "IP 별 리미터도 엣지 카운터도 분산 요청에는 부분 방어다 (위협 54)"],
  ["바인딩이 있으면 열린", "「있다」가 아니라 「부를 수 있고 답이 boolean 이다」가 조건이다 (위협 52)"],
];
//
// ⚠️ **이 면제는 넓다.** 실측: 이 정규식의 ±2줄 창이 문서 전체 비어 있지 않은 줄의 **47.7%**
//    에서 참이다(3,938줄 중 1,880줄). 즉 검사 1은 「금지 문구가 문서의 조용한 절반에 새로 들어올
//    때」만 잡는다. 그 정도로 충분한 이유는 여기 든 11종이 **설계 서술**이라 정정 맥락 밖에서
//    쓰일 일이 드물기 때문이다. **운영 상태(등록됐나·적용됐나·무엇이 라이브인가)에는 쓰지 않는다**
//    — 그쪽은 검사 10 이 훨씬 좁은 면제로 따로 본다.
const CORRECTION = /틀렸|정정|판에서|판까지|⚠️|⛔|아니다|않는다|없앴|였다|있었다|예전|고친|결함|금지 문구/;
for (const f of [...DOCS, "worker/index.js", "wrangler.jsonc"]) {
  const lines = R(f).split("\n");
  for (const [phrase, why] of FORBIDDEN) {
    lines.forEach((ln, i) => {
      if (!ln.includes(phrase)) return;
      const ctx = lines.slice(Math.max(0, i - 2), i + 3).join(" ");
      if (CORRECTION.test(ctx)) return;          // 과거 오류 설명은 통과
      bad(`${f}:${i + 1} 금지 문구 "${phrase}" — ${why}`);
    });
  }
}
ok(`낡은 문구 ${FORBIDDEN.length}종 — 정정 맥락 밖 사용 0건`);

// ── 2. 존재하지 않는 § 참조 ───────────────────────────────────────────────
//
// 다른 문서를 가리키는 참조(`2단계 §9`, `HANDOFF.md §4-6`)는 제외한다 —
// 여기서 잡으려는 것은 **자기 문서 안의 죽은 참조**다(4판의 §22 가 그것이었다).
const CROSS = /(?:\d단계|[\w.\-/]+\.md|법률 패킷|법률 자료|설계서|패킷|체크리스트)[`'"\s]*(?:의\s*)?§/;
for (const f of [STAGE3, PACKET, STAGE2]) {
  const t = R(f);
  const heads = new Set();
  for (const m of t.matchAll(/^#{2,6}\s*[^\w\d]*§?\s*([0-9]+(?:-[0-9A-Za-z]+)*)\./gm)) heads.add(m[1]);
  const has = (r) => heads.has(r) || [...heads].some((h) => h.startsWith(r + "-"));
  const dead = new Set();
  for (const m of t.matchAll(/§\s*([0-9]+(?:-[0-9A-Za-z]+)*)/g)) {
    const before = t.slice(Math.max(0, m.index - 90), m.index + 1);
    if (CROSS.test(before)) continue;            // 다른 문서 참조
    if (!has(m[1])) dead.add(m[1]);
  }
  if (dead.size) bad(`${f} 죽은 자기참조: ${[...dead].map((d) => "§" + d).join(" ")}`);
}
ok("자기 문서 안의 § 참조 — 전부 실재");

// ── 3. 번호 연속성 (위협 · 테스트 · 법률 질문) ────────────────────────────
const span = (t, from, to) => t.slice(t.indexOf(from), to ? t.indexOf(to) : undefined);
const seq = (label, nums, file) => {
  const s = [...new Set(nums)].sort((a, b) => a - b);
  if (!s.length) return bad(`${file} ${label} 번호를 하나도 못 찾았다 — 검사기가 낡았다`);
  const gaps = [];
  for (let i = s[0]; i <= s[s.length - 1]; i++) if (!s.includes(i)) gaps.push(i);
  if (gaps.length) bad(`${file} ${label} 결번: ${gaps.join(",")}`);
  else ok(`${label} ${s[0]}~${s[s.length - 1]} 연속 (${s.length}개)`);
  return s;
};

const s3 = R(STAGE3);
const threatBlock = span(s3, "## 11. 보안 위협 모델", "## 12. ");
const threats = seq("위협", [...threatBlock.matchAll(/^\|\s*\*?\*?(\d+)\*?\*?\s*\|/gm)].map((m) => +m[1]), STAGE3);
const tests = seq("테스트 T", [...s3.matchAll(/\bT(\d+)\b/g)].map((m) => +m[1]), STAGE3);
const ls = seq("법률 질문 L", [...R(PACKET).matchAll(/\bL(\d+)\b/g)].map((m) => +m[1]), PACKET);

// ── 4. 개수를 말하는 문장이 실제와 맞나 ───────────────────────────────────
// 문서가 "위협 35건" 이라고 적어 두고 표에는 38행이 있는 상태를 막는다.
const claim = (t, re, actual, what, file) => {
  for (const m of t.matchAll(re)) {
    if (+m[1] !== actual) bad(`${file} "${m[0]}" 라고 적혀 있는데 실제는 ${actual}${what}`);
  }
};
const { deployedRanges, deployedIsAncestorOfHead, commitsSinceDeploy, DEPLOYED_SOURCE,
  threatTableChangedSinceDeploy, boundaryStale, threatRows } = await import("./deployed.mjs");

const maxT = tests[tests.length - 1], maxL = ls[ls.length - 1], maxTh = threats[threats.length - 1];
for (const f of DOCS) {
  const t = R(f);
  claim(t, /위협(?:\s*모델)?\s*(\d+)\s*건/g, maxTh, "건", f);
  claim(t, /테스트\s*(?:명세\s*)?(\d+)\s*건/g, maxT, "건", f);
  claim(t, /L1~L(\d+)/g, maxL, "", f);
}
ok(`선언된 개수 == 실제 (위협 ${maxTh} · T${maxT} · L${maxL})`);

// ── 5. 판 번호가 문서들 사이에서 같은가 ───────────────────────────────────
// ⚠️ **「전부 같은 숫자」가 아니다**(2026-08-19 정정). 옛 검사는 모든 문서의 최대 판 번호가
//    같기를 요구했는데, 그러면 **역사 서술이 있는 문서가 판을 올릴 때마다 같이 거짓이 된다** —
//    법률 패킷은 자기 판(5판)이 따로 있고, 「5판이 닫은 것」 같은 기록은 지우면 안 된다.
//    지금 재는 것은 둘이다: ① 설계서가 실제로 그 판이다 ② 어느 문서도 **그보다 앞선 판**을
//    말하지 않는다(앞서 나가면 그건 아직 없는 판을 완료라고 적은 것이다).
const EDITION = 11;
const editionOf = (t) => {
  const m = [...t.matchAll(/(\d+)판/g)].map((x) => +x[1]);
  return m.length ? Math.max(...m) : null;
};
if (editionOf(R(STAGE3)) !== EDITION) bad(`${STAGE3} 가 ${EDITION}판이 아니다`);
for (const f of [PACKET, STAGE2, "CLAUDE.md", "docs/HANDOFF.md"]) {
  const e = editionOf(R(f));
  if (e !== null && e > EDITION) bad(`${f} 가 아직 없는 ${e}판을 말한다 — 설계서는 ${EDITION}판이다`);
}
ok(`설계서 ${EDITION}판 · 앞서 나간 판 번호 0건`);

// ── 3-b. **체크리스트의 「현재 판정」 줄이 말하는 판**도 EDITION 에서 파생한다 ────
//
// 재현(2026-08-25 · 돌연변이 D06): 그 줄의 `11판` 을 `10판` 으로 되돌려도 `npm test` 가
// **그대로 통과했다.** 검사 3 은 `CLAUDE.md`·`HANDOFF` 만 보고, 체크리스트는 문서 어딘가에
// `11판` 이 한 번이라도 있으면 되는 검사들만 스치고 있었다 — 그래서 이 회차에 내가
// 다른 줄에 `11판` 을 하나 더 적자마자 D06 이 살아남았다.
// **사람이 「지금 어디까지 왔나」를 읽는 줄이 정확히 이 줄이다.** 그 줄만 겨눈다.
{
  const line = R("docs/SECURITY_RELEASE_CHECKLIST.md").split("\n").find((ln) => /^\*\*현재 릴리스 상태:/.test(ln));
  if (!line) bad(`docs/SECURITY_RELEASE_CHECKLIST.md 에 「**현재 릴리스 상태:」 줄이 없다 — 그 줄의 모양이 바뀌었다`);
  else {
    if (!new RegExp(`3단계 설계 ${EDITION}판`).test(line))
      bad(`docs/SECURITY_RELEASE_CHECKLIST.md 의 현재 릴리스 상태 줄이 설계 ${EDITION}판을 말하지 않는다\n      "${line.slice(0, 110)}…"`);
    if (new RegExp(`3단계 설계 ${EDITION - 1}판`).test(line))
      bad(`docs/SECURITY_RELEASE_CHECKLIST.md 의 현재 릴리스 상태 줄이 낡은 ${EDITION - 1}판을 말한다`);
  }
}
ok(`체크리스트 현재 릴리스 상태 줄의 설계 판 == ${EDITION}판`);

// ── 6. 반드시 있어야 할 heading ───────────────────────────────────────────
const REQUIRED = [
  [STAGE3, ["## 0-5.", "## 0-6.", "## 0-7.", "## 0-8.", "## 0-9.", "### 12-2.", "### 12-3.",
            "### 5-3-5.", "### 5-4.", "### 10-5-2.", "#### ⛔ 10-6-0.",
            "### 10-7.", "### 10-8-0.", "### 10-8-1.", "## 21. 최종 판정"]],
  [PACKET, ["### 2-3.", "### 12-4."]],
];
for (const [f, heads] of REQUIRED) {
  const t = R(f);
  for (const h of heads) if (!t.includes(h)) bad(`${f} 필수 절 없음: ${h}`);
}
ok("필수 절 전부 존재");

// ── 7. 현재 상태와 역사 기록이 갈려 있는가 ────────────────────────────────
//
// 무엇이 문제였나(2026-08-18 재현): `CLAUDE.md` 는 「4단계 로컬 구현 완료」라고 적고, 같은 날
// `SECURITY_RELEASE_CHECKLIST.md` 는 「코드 0줄」, `STAGE3 §21` 은 「4단계는 착수하지 않았다」라고
// 적고 있었다. **셋 다 test-docs 를 통과했다** — 검사 1의 정정 문맥 면제(±2줄에 ⚠️ 하나면 통과)가
// 너무 넓어서, 낡은 **현재 상태**까지 역사 설명으로 봐 준 것이다.
//
// 고친 방법: 문서마다 현재 상태를 `<!-- 현재상태:시작/끝 -->` 로 **명시적으로 묶는다.**
// 그 안에서는 **면제가 없다.** 밖은 전부 역사 기록이라 옛 판정이 그대로 있어도 통과한다.
const NOW0 = "<!-- 현재상태:시작 -->", NOW1 = "<!-- 현재상태:끝 -->";
// 현재 상태 블록 안에서는 이 문구들이 곧 거짓이다.
const STALE_NOW = [
  [/코드 0줄/, "4단계 코드는 2026-08-18 에 로컬로 구현됐다"],
  [/미착수|착수하지 않았다|착수 조건/, "4단계는 착수됐다"],
  [/전부 없다/, "산출물은 저장소에 있다(설계서 §13-6)"],
  [/설계만이고/, "같음"],
];
// ⛔ **`NOW_MUST` 는 폐기했다**(2026-08-29). 「4단계가 어디까지 됐는지」를 **모든 현재상태
// 블록에 적으라고 요구**했는데, 그 요구가 곧 단계 상태를 여섯 문서에 복제시키는 압력이었다.
// 단계 상태는 이제 `CLAUDE.md` §1-1 의 stage-contract 하나가 소유한다.
const NOW_FILES = ["CLAUDE.md", "docs/HANDOFF.md", "docs/SECURITY_RELEASE_CHECKLIST.md", STAGE3];
for (const f of NOW_FILES) {
  const t = R(f);
  const i = t.indexOf(NOW0), j = t.indexOf(NOW1);
  if (i < 0 || j < i) { bad(`${f} 에 현재상태 블록이 없다 — 현재와 과거를 가를 수 없다`); continue; }
  if (t.indexOf(NOW0, i + 1) >= 0) bad(`${f} 에 현재상태 블록이 둘 이상이다 — 원본이 하나여야 한다`);
  const now = t.slice(i, j);
  // ⚠️ **줄 단위로 본다.** 블록 전체에 걸면 「이후 단계는 미착수」처럼 지금도 참인 문장까지
  //    걸린다. 잡으려는 것은 **4단계·구현을 두고 낡은 말을 하는 줄**이다.
  for (const ln of now.split("\n")) {
    if (!/4단계|구현/.test(ln)) continue;
    for (const [re, why] of STALE_NOW) {
      if (re.test(ln)) bad(`${f} 현재상태 블록에 ${re} 가 있다 — ${why}\n      "${ln.trim().slice(0, 90)}"`);
    }
  }
}
// 같은 문구가 **블록 밖(역사 기록)에는** 남아 있어야 정상이다. 지워 버리면 왜 그렇게 판단했는지가
// 사라진다 — 이 저장소가 세 판 연속으로 「완료」를 잘못 선언한 기록이 바로 거기 있다.
{
  const t = R(STAGE3);
  const hist = t.slice(t.indexOf(NOW1));
  if (!hist.includes("코드 0줄")) bad(`${STAGE3} 역사 기록에서 옛 판정이 지워졌다 — 왜 틀렸는지가 사라진다`);
}
ok(`현재상태 블록 ${NOW_FILES.length}개 — 낡은 현재 상태 0건 · 역사 기록 보존`);

// ── 8. 방침이 아직 확정 안 된 보유기간을 단정하지 않는가 ──────────────────
// 결정 E: 세 항이 확정되기 전에는 privacy.html 에 숫자를 적지 않는다.
const priv = R("privacy.html");
for (const m of priv.matchAll(/(\d+)\s*일\s*(?:뒤|후)에?\s*(?:반드시\s*)?(?:삭제|지웁|지워)/g)) {
  bad(`privacy.html 확정되지 않은 보유기간을 단정: "${m[0]}" (설계서 §10-5)`);
}
ok("privacy.html — 미확정 보유기간 단정 0건");

// ── 9. 스위트 개수는 package.json 에서 읽는다 ─────────────────────────────
// 문서에 "16개 스위트" 를 손으로 적어 두면 스위트가 늘어도 아무도 안 고친다.
// 개수의 원본은 `package.json` 의 test 스크립트 하나뿐이다.
const testScript = JSON.parse(R("package.json")).scripts.test;
const suiteList = /for t in ([^;]+);/.exec(testScript);
if (!suiteList) bad("package.json 의 test 스크립트에서 스위트 목록을 못 읽었다 — 검사기가 낡았다");
const SUITES = suiteList ? suiteList[1].trim().split(/\s+/).length : 0;
// ⚠️ **두 어순을 다 본다**(2026-08-22). 전에는 「N개 스위트」만 봐서 「스위트 N개」는 그냥
//    지나갔다 — 실제로 그 형태로 적힌 문장이 문서 여러 곳에 있었다.
// ⚠️ **과거 서술은 면제한다.** 「그 돌연변이가 스위트 25개를 전부 통과했다」는 **그때의 사실**이고
//    지금 개수로 고치면 오히려 거짓이 된다. 현재 주장만 잰다.
const SUITE_RE = /(?:(\d+)\s*개\s*스위트|스위트\s*\*{0,2}(\d+)\s*개)/g;
// ⚠️ 과거인지 현재인지는 **한국어 과거 어미**로 가른다 — 「…를 전부 통과했다」는 그때의 사실이고
//    「…를 전부 통과한다」는 지금의 주장이다. 낱말 목록을 늘리는 대신 어미를 본다(목록은 낡는다).
// ⚠️ 강조 기호(`**`·백틱)를 떼고 본다. 「전부 통과**했다」처럼 사이에 끼면 낱말이 끊긴다.
// ⚠️ **앞뒤 한 줄까지 창으로 본다.** 표가 아닌 본문은 줄바꿈이 문장 가운데 오므로,
//    한 줄만 보면 「스위트 23개가\n… 통과하는 상태에서 나왔다」의 뒤쪽을 놓친다.
// ⚠️ `HIST` 는 아래에서 선언되므로 여기서 참조하지 않는다(TDZ).
const PAST_ENDING = /(됐|렀|났|했|였|았|었|졌|갔|왔|쟀|뒀|봤|났|섰)다|당시|그때|역사 기록|⛔/;
const plain = (t) => t.replace(/[*`]/g, "");
for (const f of DOCS) {
  const lines = R(f).split("\n");
  lines.forEach((ln, i) => {
    const window = plain(lines.slice(Math.max(0, i - 1), i + 2).join(" "));
    if (PAST_ENDING.test(window)) return;
    for (const m of plain(ln).matchAll(SUITE_RE)) {
      const got = +(m[1] ?? m[2]);
      if (got !== SUITES)
        bad(`${f}:${i + 1} "${m[0]}" 라고 적혀 있는데 실제는 ${SUITES}개 (package.json)`);
    }
  });
}
ok(`스위트 개수 ${SUITES}개 — package.json 과 문서가 일치`);

// ── 10. 낡은 「현재 운영 상태」가 되살아나지 않았나 ────────────────────────
//
// ⚠️ 검사 1의 `CORRECTION` 은 여기 쓰지 않는다. 그 정규식은 「않는다·아니다·였다」처럼
//    흔한 낱말을 포함해서, 운영 상태 문장 근처에서는 **거의 항상 참**이 되어 다 통과시킨다.
//    그래서 여기서는 **명시적인 역사 표식만** 면제한다 — 「당시 사실」·「역사 기록」·⛔.
//    날짜가 있다는 이유만으로도 통과시키지 않는다(현재형 문장에도 날짜는 붙는다).
const HIST = /당시 사실|역사 기록|⛔/;
const OLD_DEPLOYS = "acdecfa2|fa7d8ef0|774015e9";
const STALE_OPS = [
  [/RL_KEY[^\n]{0,20}(도\s*)?미등록|RL_KEY[^\n]{0,20}아직 등록되지|RL_KEY[^\n]{0,20}등록 전이라/,
   "RL_KEY 는 2026-08-17 production 에 등록됐다"],
  [/0004[^\n]{0,20}(아직|미적용)|아직 원격에 없다/, "0004 는 2026-08-17 원격에 적용됐다"],
  [/운영 미반영/, "1단계는 2026-08-17 배포 f72f5225 로 운영 반영됐다"],
  // 2026-08-19 실측으로 닫혔다. 「아직 열려 있다」·「만료를 기다린다」는 이제 거짓이다.
  [/엣지 캐시[^\n]{0,30}(아직 열려|여전히 원문|만료 대기|만료를 기다)|내부 파일 7개[^\n]{0,20}열려 있다/,
   "옛 엣지 캐시 7개는 2026-08-19 18:15 KST 실측에서 전부 SPA 폴백이었다"],
  [new RegExp(`현재 라이브[^\\n]*(${OLD_DEPLOYS})|(${OLD_DEPLOYS})[^\\n]*현재 라이브`),
   "현재 라이브는 f72f5225(source cba3d3a) 다"],
];
// 면제는 셋뿐이고 전부 **그 줄 안에서** 판정한다 — 앞뒤 줄의 낱말로 통과시키지 않는다.
//  ① **일치한 문구 자체가** `~~취소선~~` 안에 있음 — 닫힌 과거 항목인 경우
//  ② 문구 바로 뒤(40자 안)의 부정 — "RL_KEY 미등록도 DB 오류도 **아니다**"
//  ③ 명시적 역사 표식 — 「당시 사실」·「역사 기록」·⛔
const struckAt = (ln, at) => {
  for (const m of ln.matchAll(/~~[^~]*~~/g)) {
    if (at >= m.index && at < m.index + m[0].length) return true;
  }
  return false;
};
if (!struckAt("~~RL_KEY 미등록~~", 2) ||
    struckAt("~~닫힌 옛 항목~~ · RL_KEY 미등록", "~~닫힌 옛 항목~~ · ".length)) {
  bad("취소선 면제가 일치한 문구 바깥까지 번진다 — 낡은 운영 상태를 숨길 수 있다");
}
const exempt = (ln, at) =>
  struckAt(ln, at) || /아니(다|었|라)/.test(ln.slice(at, at + 40)) || HIST.test(ln);
for (const f of DOCS) {
  const lines = R(f).split("\n");
  for (const [re, why] of STALE_OPS) {
    lines.forEach((ln, i) => {
      const m = re.exec(ln);
      if (!m) return;
      if (exempt(ln, m.index)) return;
      // 역사 표식은 절 전체에 걸리기도 한다(앞 2줄까지만 본다).
      if (HIST.test(lines.slice(Math.max(0, i - 2), i).join(" "))) return;
      bad(`${f}:${i + 1} 낡은 운영 상태 — ${why}\n      "${ln.trim().slice(0, 90)}"`);
    });
  }
}
ok(`낡은 운영 상태 ${STALE_OPS.length}종 — 역사 표식 밖 사용 0건`);

// ── 11. 공식 단계 상태 — **폐쇄형 계약 하나**만 읽는다 (2026-08-29 재설계) ──
//
// ⛔ **자연어 판정기를 폐기했다.** 그전 판은 여섯 문서의 자유로운 한국어 문장에서 「이 단계가
//    끝났는가」를 정규식으로 **추측**했고, 그래서 회차마다 같은 무늬의 우회가 새로 나왔다.
//    이번 회차에 셋을 다시 재현했고 **셋 다 `exit 0`** 이었다:
//      ⓐ 4단계 행과 **빈 줄로 분리된 문단**에 「로컬 코드·migration·테스트는 구현 완료다」
//      ⓑ 비원본 문서에 「운영 단계 판정은 이 문서를 **기준으로 사용한다**」(원본 동의어)
//      ⓒ 현재 블록에 「옛 상태는 다음과 같았다」·「8판에서 마지막 예외를 닫았다」(역사 목록 밖)
//    낱말을 더 넣어도 끝나지 않는다 — 한국어는 같은 뜻을 무한히 다르게 쓸 수 있고, 목록은
//    **언제나 공격자보다 늦다.** 그래서 구조를 바꾼다: **상태는 문장이 아니라 계약이다.**
//      ① 공식 단계 상태는 `CLAUDE.md` §1-1 의 `stage-contract` **한 곳**이 소유한다.
//      ② 다른 다섯 문서는 상태를 복제하지 않고 **정해진 참조 문장 하나**로 그 계약을 가리킨다.
//      ③ 검증기는 **의미를 판정하지 않는다** — 마커·키·순서·값이라는 **구조**만 본다.
// ⚠️ **그래서 이 검사는 「문서의 한국어 모순이 없다」를 보장하지 않는다.** 그 보장은 사람의
//    전수검토가 하고 결과는 보고서에 따로 적는다. 출력이 그보다 넓게 말하지 않게 한다.
const C0 = "<!-- stage-contract:start -->", C1 = "<!-- stage-contract:end -->";
// **키 순서도 계약이다.** 누락·중복·추가·순서 변경은 전부 실패다.
const CONTRACT_KEYS = ["schema", "stage_1", "stage_2", "stage_3", "stage_4",
                       "remote_account_infra", "public_release"];
const CONTRACT_VALUES = ["complete", "incomplete", "no-go"];
// 지금 사실. ⛔ **사용자 기대에 맞추어 고치지 않는다** — 값을 바꾸려면 근거가 먼저다.
//    `stage_3=complete` 는 **기술 상세 설계가 닫혔다**는 뜻이고,
//    `stage_4=complete` 는 **위협 93·94 의 구현·테스트·돌연변이가 저장소에 있다**는 뜻이다
//    (2026-08-31 · `scripts/_mutate-lib.mjs`·`scripts/mutate.mjs` · `test-verifier` V8~V38·G12 ·
//     `scripts/mutations.mjs` M173~M206 · 돌연변이 전수 실행 종료 코드 0).
//    `remote_account_infra` 와 `public_release` 는 단계와 **별개 축**이라 따로 둔다.
const CONTRACT_NOW = {
  schema: "1",
  stage_1: "complete", stage_2: "complete", stage_3: "complete", stage_4: "complete",
  remote_account_infra: "incomplete", public_release: "no-go",
};
// 계약 본문을 **한 줄씩** 읽는다. `key=value` 아닌 행은 주석이든 표든 설명 문장이든 전부 실패다.
function parseContract(name, text) {
  const out = [], a = text.split(C0).length - 1, b = text.split(C1).length - 1;
  if (a !== 1) out.push(`${name} stage-contract **시작** 마커가 ${a}개다 — 정확히 1개여야 한다`);
  if (b !== 1) out.push(`${name} stage-contract **끝** 마커가 ${b}개다 — 정확히 1개여야 한다`);
  if (out.length) return { problems: out, pairs: null };   // 못 읽으면 거기서 멈춘다(fail-closed)
  const i = text.indexOf(C0), j = text.indexOf(C1);
  if (i > j) return { problems: [`${name} stage-contract 마커 순서가 뒤집혔다 — 시작이 끝보다 앞이어야 한다`], pairs: null };
  const pairs = [];
  for (const raw of text.slice(i + C0.length, j).split("\n")) {
    const ln = raw.trim();
    if (!ln) continue;
    const m = /^([a-z][a-z0-9_]*)=(\S+)$/.exec(ln);
    if (!m) {
      out.push(`${name} stage-contract 안에 key=value 가 아닌 행이 있다 — 주석·표·설명 문장·`
        + `날짜를 넣지 않는다\n      "${ln.slice(0, 80)}"`);
      continue;
    }
    pairs.push([m[1], m[2]]);
  }
  return { problems: out, pairs };
}
function contractProblems(name, text, expect) {
  const { problems: out, pairs } = parseContract(name, text);
  if (!pairs) return out;
  const keys = pairs.map(([k]) => k);
  // ⛔ **키 집합이 아니라 순서까지 본다.** 순서가 계약이 아니면 누락·중복이 정렬로 숨는다.
  if (keys.length !== CONTRACT_KEYS.length || keys.some((k, n) => k !== CONTRACT_KEYS[n]))
    out.push(`${name} stage-contract 의 키가 [${keys.join(", ")}] 다 — `
      + `정확히 [${CONTRACT_KEYS.join(", ")}] 가 이 순서로 한 번씩이어야 한다`);
  for (const [k, v] of pairs) {
    if (!CONTRACT_KEYS.includes(k)) continue;              // 키 문제는 위에서 이미 말했다
    const good = k === "schema" ? v === "1" : CONTRACT_VALUES.includes(v);
    if (!good)
      out.push(`${name} stage-contract 의 ${k} 값이 「${v}」 다 — `
        + `${k === "schema" ? "1" : CONTRACT_VALUES.join(" · ")} 만 허용한다`);
    else if (expect && expect[k] && v !== expect[k])
      out.push(`${name} stage-contract 의 ${k} 가 ${v} 다 — 지금 사실은 ${expect[k]}`);
  }
  return out;
}
// 비원본 문서가 두는 **정해진 참조 문장 하나.** 글자 하나라도 다르면 실패다 — 「비슷한 뜻」을
// 받아 주는 순간 다시 자연어 판정이 된다.
const REF_SENTENCE = "공식 단계 상태는 `CLAUDE.md` §1-1 의 stage-contract 만 사용한다. "
  + "이 문서는 단계 상태를 복제하지 않는다.";
// 비원본 문서가 **자기를 단계 상태의 기준이라고 선언**하는 문장.
// ⚠️ **자연어 전체를 이해한다고 주장하지 않는다** — 「단계 상태/단계 판정」과
//    「원본·기준·우선·판단 근거·source of truth」가 **가까이 함께** 오는 구조 하나만 금지한다.
const ORIGIN_WORD = /원본|기준|우선|판단 근거|source of truth/i;
function originClaims(name, text) {
  const out = [];
  const base = text.split(REF_SENTENCE).join(" ");         // 정해진 참조 문장은 예외다
  for (const m of base.matchAll(/단계 (상태|판정)/g)) {
    const s = base.slice(Math.max(0, m.index - 40), m.index + 60);
    if (!ORIGIN_WORD.test(s)) continue;
    if (/CLAUDE\.md`?\s*§1-1|stage-contract/.test(s)) continue;   // 원본을 지목하는 문장은 정상
    out.push(`${name} 이 단계 상태를 자기 기준으로 선언한다 — 공식 단계 상태의 원본은 `
      + `CLAUDE.md §1-1 의 stage-contract 하나다\n      "${s.replace(/\n/g, " ").trim().slice(0, 100)}"`);
  }
  return out;
}
// 비원본 문서 하나가 만족해야 할 것 전부. ⛔ 「현재 판정:」 은 옛 자연어 계약의 잔재라 0건이다.
function refDocProblems(name, text) {
  const out = [];
  const c = (text.split(C0).length - 1) + (text.split(C1).length - 1);
  if (c) out.push(`${name} 에 stage-contract 마커가 ${c}개 있다 — 공식 단계 계약은 CLAUDE.md §1-1 하나다`);
  const n = text.split(REF_SENTENCE).length - 1;
  if (n !== 1) out.push(`${name} 의 단계 계약 참조 문장이 ${n}개다 — 정확히 1개여야 한다`);
  out.push(...verdictStrings(name, text));
  out.push(...originClaims(name, text));
  return out;
}
// 「현재 판정:」 은 **여섯 문서 전부**에서 0건이다(원본 포함) — 상태를 말하는 자리는 계약뿐이다.
function verdictStrings(name, text) {
  const v = text.split("현재 판정:").length - 1;
  return v ? [`${name} 에 「현재 판정:」 이 ${v}개 있다 — 단계 상태 복제본이다. `
    + `상태를 말하는 자리는 CLAUDE.md §1-1 의 stage-contract 하나뿐이다`] : [];
}

// ── 11a. 합성 자기검사 — **실제 문서를 읽는 함수와 같은 함수를 쓴다** ──────
{
  const wrap = (body) => `머리말\n${C0}\n${body}\n${C1}\n꼬리말`;
  const OKC = CONTRACT_KEYS.map((k) => `${k}=${CONTRACT_NOW[k]}`).join("\n");
  const swap = (k, v) => CONTRACT_KEYS.map((x) => `${x}=${x === k ? v : CONTRACT_NOW[x]}`).join("\n");
  const REF_OK = `머리말\n${REF_SENTENCE}\n꼬리말`;

  // ⛔ **음수 입력 21종.** 전부 최소 한 개의 **구체적인** 오류를 내야 한다.
  const NEG = [
    ["N1  계약 없음",          () => contractProblems("N1", "본문뿐", CONTRACT_NOW), "시작** 마커가 0개다"],
    ["N2  시작 마커만",        () => contractProblems("N2", `${C0}\n${OKC}`, CONTRACT_NOW), "끝** 마커가 0개다"],
    ["N3  끝 마커만",          () => contractProblems("N3", `${OKC}\n${C1}`, CONTRACT_NOW), "시작** 마커가 0개다"],
    ["N4  마커 순서 역전",     () => contractProblems("N4", `${C1}\n${OKC}\n${C0}`, CONTRACT_NOW), "마커 순서가 뒤집혔다"],
    ["N5  계약 두 개",         () => contractProblems("N5", `${wrap(OKC)}\n${wrap(OKC)}`, CONTRACT_NOW), "시작** 마커가 2개다"],
    ["N6  키 누락",            () => contractProblems("N6", wrap(OKC.split("\n").slice(0, 6).join("\n")), CONTRACT_NOW), "의 키가 ["],
    ["N7  키 중복",            () => contractProblems("N7", wrap(`${OKC}\nstage_4=complete`), CONTRACT_NOW), "의 키가 ["],
    ["N8  알 수 없는 키",      () => contractProblems("N8", wrap(`${OKC}\nstage_5=complete`), CONTRACT_NOW), "의 키가 ["],
    ["N9  키 순서 변경",       () => contractProblems("N9", wrap(OKC.split("\n").reverse().join("\n")), CONTRACT_NOW), "의 키가 ["],
    ["N10 stage_3=incomplete", () => contractProblems("N10", wrap(swap("stage_3", "incomplete")), CONTRACT_NOW), "지금 사실은"],
    ["N11 stage_4=incomplete", () => contractProblems("N11", wrap(swap("stage_4", "incomplete")), CONTRACT_NOW), "지금 사실은"],
    ["N12 원격 인프라 complete", () => contractProblems("N12", wrap(swap("remote_account_infra", "complete")), CONTRACT_NOW), "지금 사실은"],
    ["N13 출시 complete",      () => contractProblems("N13", wrap(swap("public_release", "complete")), CONTRACT_NOW), "지금 사실은"],
    ["N14 알 수 없는 값",      () => contractProblems("N14", wrap(swap("stage_4", "partial")), CONTRACT_NOW), "만 허용한다"],
    ["N15 계약 안 설명 문장",  () => contractProblems("N15", wrap(`${OKC}\n남은 것은 위협 93·94 다`), CONTRACT_NOW), "key=value 가 아닌 행"],
    ["N16 계약 안 완료 문장",  () => contractProblems("N16", wrap(`${OKC}\n로컬 구현 완료`), CONTRACT_NOW), "key=value 가 아닌 행"],
    ["N17 비원본에 계약",      () => refDocProblems("N17", `${REF_OK}\n${wrap(OKC)}`), "stage-contract 마커가"],
    ["N18 참조 문장 삭제",     () => refDocProblems("N18", "머리말\n꼬리말"), "참조 문장이"],
    ["N19 참조 문장 중복",     () => refDocProblems("N19", `${REF_OK}\n${REF_SENTENCE}`), "참조 문장이"],
    ["N20 비원본에 현재 판정:", () => refDocProblems("N20", `${REF_OK}\n| 4단계 | 현재 판정: 미완료 |`), "단계 상태 복제본이다"],
    ["N21 원본 동의어",        () => refDocProblems("N21", `${REF_OK}\n운영 단계 판정은 이 문서를 기준으로 사용한다.`), "자기 기준으로 선언한다"],
  ];
  // ⛔ **각 음수는 자기 규칙이 낸 오류를 요구한다.** 「문제가 하나라도 있으면 통과」로 두면
  //    다른 검사가 대신 잡아 주는 동안 그 규칙이 죽어 있어도 초록이다 — 실측으로 확인했다:
  //    `key=value` 행 검사를 통째로 지웠는데 N15·N16 이 **키 개수 오류로** 통과했다.
  for (const [id, run, want] of NEG) {
    const p = run();
    if (!p.length) { bad(`단계 계약 자기검사 ${id}: ★ 통과시킨다 — 구조 위반을 못 본다`); continue; }
    if (!p.some((m) => m.includes(want)))
      bad(`단계 계약 자기검사 ${id}: 다른 규칙이 대신 잡았다 — 「${want}」 를 말해야 한다\n      ${p[0].split("\n")[0]}`);
  }
  // ✅ **정상 입력.** 지금 사실을 그대로 적은 문서는 문제 0건이어야 한다.
  for (const [id, p] of [
    ["P1 정확한 계약", contractProblems("P1", wrap(OKC), CONTRACT_NOW)],
    ["P2 정확한 참조 문장", refDocProblems("P2", REF_OK)],
    // ✅ **역사는 그대로 둔다** — 과거 실패 기록은 단계 계약과 무관하다.
    ["P3 역사 절의 과거 기록", refDocProblems("P3",
      `${REF_OK}\n## 역사 기록\n8판에서 완료 판정을 철회했다. 옛 상태는 다음과 같았다.`)],
    // ✅ **운영 절차의 원본**은 단계 상태의 원본과 다른 축이라 통과해야 한다.
    ["P4 운영 절차 원본", refDocProblems("P4",
      `${REF_OK}\n원격 작업 절차의 원본은 이 문서다.`)],
  ]) if (p.length) bad(`단계 계약 자기검사 ${id}: 정상 입력을 실패로 읽는다 — ${p[0]}`);
}

// ── 11b. 실제 문서 — 계약 1개 · 참조 5개 · 「현재 판정:」 0건 ───────────────
const REF_DOCS = ["docs/HANDOFF.md", "docs/SECURITY_RELEASE_CHECKLIST.md", STAGE3, STAGE2,
                  "docs/OPS_RUNBOOK.md"];
for (const msg of contractProblems("CLAUDE.md", R("CLAUDE.md"), CONTRACT_NOW)) bad(msg);
for (const msg of verdictStrings("CLAUDE.md", R("CLAUDE.md"))) bad(msg);
for (const f of REF_DOCS) for (const msg of refDocProblems(f, R(f))) bad(msg);
// ⛔ **보장 범위를 넓게 말하지 않는다.** 이 검사가 보는 것은 구조뿐이다.
ok(`공식 단계 계약 — CLAUDE.md §1-1 의 stage-contract 1개(키 ${CONTRACT_KEYS.length}개·순서·값·현재 사실) · `
  + `비원본 문서 ${REF_DOCS.length}개에 계약 0개 · 참조 문장 각 1개 · `
  + `「현재 판정:」 ${REF_DOCS.length + 1}개 문서에서 0건 · 자기 기준 선언 0건 `
  + `(구조 검사만 — 문서의 한국어 의미는 재지 않는다 · 자기검사 음수 N1~N21 · 정상 P1~P4)`);

// ── 11b. 단계 행이 **근거**를 함께 적는가 ─────────────────────────────────
// 「완료」만 적고 무엇을 재서 그렇게 판정했는지 안 적는 것이 이 저장소가 세 번 반복한 실수다.
// ⛔ 여기서 **완료 여부를 읽지 않는다** — 그건 위의 `현재 판정:` 필드가 소유한다.
const STAGE_FACTS = [
  [1, [/완료 2026-08-19|2026-08-19 실측|08-19 18:15/, /엣지 캐시/], [/운영 미반영/, /만료(를)? 기다/],
   "1단계는 2026-08-19 실측(canonical 7개 전부 SPA 폴백)으로 완료다"],
  // ⚠️ **2026-08-26 에 뒤집힌 검사다.** 8월 25일까지 여기는 `/외부 법률 검토 미완료/` 를
  //    **필수로 요구**하고 있었다 — 즉 검사가 「외부 상담을 안 받았다」를 2단계 행에 **강제**했다.
  //    사용자 결정으로 외부 전문가 상담이 필수 범위에서 제외된 뒤로 그 요구는 **거짓을 강제한다.**
  [2, [/정책 결정|결정 완료|완료 2026-08-26/,
       /외부 전문가 상담[^|]*해당 없음|필수 범위에서 제외/,
       /법적 적합성 보증이 아니다|법적 적합성 보증도 아니다/],
   [/외부 법률 검토 완료/, /변호사 검토 완료/, /외부 법률 검토 미완료/,
    /4단계[^|]*구현 완료/], "2단계는 완료이고, 외부 전문가 상담은 해당 없음(필수 범위 제외)이다"],
  // ⚠️ **판 번호를 손으로 적지 않는다.** `EDITION` 하나를 올리면 두 문서가 같이 실패한다.
  [3, [new RegExp(`${EDITION}판`), /결정/], [/3단계[^|]*미착수/, new RegExp(`${EDITION - 1}판(으로)? 완료`)],
   `3단계는 ${EDITION}판 완료이고, 그 완료는 사용자 결정 0~7 과 §0-21·§0-22 에 기대고 있다`],
  // 4단계는 **미완료**다. 무엇이 없어서 미완료인지와, 원격을 어디까지 했는지를 함께 요구한다.
  // ⛔ **`/로컬 구현 완료/` 를 요구하지 않는다** — 그 요구가 곧 위의 거짓 양성이었다.
  [4, [/위협 \**93·94\**|93·94/, RE_LIVE, /계정 인프라는? (하나도 )?(안|미)/],
   [/미착수/, /코드 0줄/, /출시 완료/, /원격 미반영\.|원격 반영 0건/],
   "4단계는 위협 93·94 가 없어서 미완료이고, 안전 동기화 배포만 실행됐다"],
];
for (const [n, must, mustNot, why] of STAGE_FACTS) {
  // ⛔ **`docs/HANDOFF.md` 는 더 이상 대상이 아니다** — 그 문서의 단계표는 2026-08-29 에
  //    제거됐다(상태를 복제하지 않는다). 근거를 적는 자리는 `CLAUDE.md` §1-1 하나다.
  for (const f of ["CLAUDE.md"]) {
    const rows = R(f).split("\n").filter((ln) => new RegExp(`^[>\\s]*\\|\\s*\\*{0,2}${n}단계`).test(ln));
    if (!rows.length) { bad(`${f} 에 ${n}단계 행이 없다 — 단계 현황표가 사라졌거나 모양이 바뀌었다`); continue; }
    const row = rows.join(" ");
    for (const re of must) if (!re.test(row)) bad(`${f} ${n}단계 행에 ${re} 가 없다 — ${why}`);
    for (const re of mustNot) if (re.test(row)) bad(`${f} ${n}단계 행에 ${re} 가 남아 있다 — ${why}`);
  }
}
ok("CLAUDE.md §1-1 단계 근거표의 1~4단계 근거가 남아 있다");

// ── 11c. **S10(4단계 완료의 현재형 주장 탐지)은 폐기했다** (2026-08-29) ────
// 그 검사는 「4단계 로컬 구현 완료」 같은 **문형 목록**으로 완료 주장을 잡았다 — 목록에 없는
// 표현은 그냥 지나갔고, 이번 회차의 RED 재현이 정확히 그것이었다. 단계 상태는 이제
// `CLAUDE.md` §1-1 의 `stage-contract` 가 소유하고, 다른 문서는 상태를 복제하지 않는다.
// ⚠️ **그 대신 문서의 한국어 의미는 자동으로 보장되지 않는다** — 사람의 전수검토 몫이다.

// ── 11b. 4단계 산출물이 실제로 있는가 ─────────────────────────────────────
// 문서가 「구현 완료」라고 말하는데 파일이 없으면, 그 선언이 가장 위험한 거짓말이 된다.
// ⚠️ **이것은 「도는가」를 재지 않는다** — 그건 런타임 테스트의 몫이다. 여기서는 존재만 본다.
for (const f of ["worker/policies.js", "worker/ledger.js", "worker/ops.js", "worker/cleanup/index.js",
                 "worker/ledger-schema.sql", "policies/manifest.json",
                 "migrations/0005_policy_events_and_signup_states.sql",
                 "migrations-ledger/0001_ledger_init.sql",
                 "scripts/test-signup.mjs", "scripts/test-policies.mjs",
                 "scripts/test-deletion-ledger.mjs", "scripts/test-cleanup.mjs"]) {
  if (!existsSync(new URL("../" + f, import.meta.url))) bad(`4단계 산출물이 없는데 문서는 구현 완료라 말한다: ${f}`);
}
ok("4단계 산출물 12개 전부 존재");

// ── 11c. 「원격에 반영했다」고 말하지 않는가 ──────────────────────────────
// 로컬 구현과 운영 반영은 다른 말이다. 섞이면 다음 사람이 배포된 줄 알고 검증을 건너뛴다.
const REMOTE_CLAIMS = [
  [/ledger D1[^\n]{0,30}(생성 완료|만들었다)/, "ledger D1 은 아직 만들지 않았다"],
  [/0005[^\n]{0,20}(원격에 )?적용 완료/, "0005 는 원격에 적용하지 않았다"],
  [/(SIGNUP_STATE_KEY|TOMBSTONE_KEY|DELETION_KEY)[^\n]{0,20}등록 완료/, "새 시크릿은 등록하지 않았다"],
  [/정리 (크론|Worker)[^\n]{0,20}배포 완료/, "정리 Worker 는 배포하지 않았다"],
];
for (const f of DOCS) {
  const lines = R(f).split("\n");
  for (const [re, why] of REMOTE_CLAIMS) {
    lines.forEach((ln, i) => {
      if (!re.test(ln)) return;
      if (HIST.test(ln) || /아니|안 했|않았|없다|금지|대기|예정/.test(ln)) return;
      bad(`${f}:${i + 1} 원격 반영을 완료라고 말한다 — ${why}\n      "${ln.trim().slice(0, 90)}"`);
    });
  }
}
ok(`원격 반영 과장 ${REMOTE_CLAIMS.length}종 — 0건`);

// ── 11d. 복원 금지 gate 를 손으로 열지 않았나 ─────────────────────────────
// `noActiveLeases` 는 **질의 결과여야 하는 값**이다. 코드에 `true` 로 적으면 gate 가
// 「지금 요청이 도는가」를 안 보고 열린다 — 그게 결정 A′ 가 막으려던 바로 그것이다.
{
  // ⚠️ **주석을 뺀다.** 규칙을 적어 둔 문장("손으로 noActiveLeases: true 를 적지 않는다")까지
  //    벌하면, 규칙을 문서화하는 것이 검사 실패가 된다 — 같은 함정을 이미 한 번 밟았다.
  const strip = (t) => t.split("\n").filter((ln) => !/^\s*(\/\/|\*|\/\*)/.test(ln)).join("\n");
  const ops = strip(R("worker/ops.js"));
  if (/noActiveLeases:\s*true/.test(ops)) {
    bad("worker/ops.js 가 noActiveLeases 를 손으로 true 로 적었다 — 그 값은 drainReport() 의 질의 결과여야 한다");
  }
  for (const k of ["oldDeployments", "regressionTests"]) {
    if (new RegExp(k + "\\s*:\\s*true").test(ops)) {
      bad(`worker/ops.js 가 ${k} 를 true 로 적었다 — 원격 증명 없이 복원 금지가 풀린다`);
    }
  }
  // 7판 방어: 재개방 판정이 다시 호출자 함수를 받으면 위협 44 가 되살아난다.
  for (const [re, why] of [
    [/reopenReport\s*\(\s*env\s*,\s*\{[^}]*markFns/, "재개방 판정이 호출자 함수를 다시 받는다 (위협 44)"],
    [/export async function reconcile\(env, \{ mark[,\s}]/, "reconciliation 이 호출자 함수를 다시 받는다 (위협 46)"],
    [/READS_USER_DATA = new Set\(\["open"\]\)/, "maintenance 도 읽기를 허용한다 — 옆문이 다시 열린다 (위협 43)"],
  ]) {
    if (re.test(ops)) bad(`worker/ops.js ${why}`);
  }
  // 리미터가 임차증보다 뒤로 가면 위협 47 이 되살아난다. **순서를 소스에서 직접 잰다.**
  // ⚠️ **자리가 셋이 됐다**(2026-08-22 · 위협 52·56). 엣지 사전 거름이 게이트보다 앞이고,
  //    게이트가 우리 카운터보다 앞이고, 카운터가 임차증보다 앞이다. 하나라도 뒤집히면
  //    「막힌 요청이 DB 를 만진다」가 되살아난다.
  {
    const idx = strip(R("worker/index.js"));
    const edge = idx.indexOf("await edgeVerdict(env, req,");
    const gate = idx.indexOf("gate = await readMode(env)");
    const rl = idx.indexOf("await countVerdict(env, req, rt.bucket)");
    const lease = idx.indexOf("await acquireLease(env, LEASE_MODES_REQUEST)");
    if (edge < 0 || gate < 0 || rl < 0 || lease < 0)
      bad("worker/index.js 에서 엣지 거름·게이트·리미터·임차증 자리를 못 찾았다 — 검사기가 낡았다");
    else {
      if (edge > gate) bad("worker/index.js 의 엣지 사전 거름이 게이트보다 뒤에 있다 — 고장 난 바인딩의 503 이 ledger 를 읽는다 (위협 52)");
      // ⚠️ **이 줄이 없었다**(2026-08-22 에 더했다). 주석은 셋의 순서를 말하면서 실제로는 둘만
      //    쟀다 — 게이트와 카운터가 뒤집혀도 아무 검사가 실패하지 않았다. 그 상태에서는
      //    유지보수로 전환한 뒤에도 카운터가 계속 쓴다(위협 49 가 닫은 자리).
      if (gate > rl) bad("worker/index.js 의 유지보수 게이트가 리미터보다 뒤에 있다 — 닫힌 뒤에도 카운터가 쓴다 (위협 49)");
      if (rl > lease) bad("worker/index.js 의 리미터가 임차증보다 뒤에 있다 — 막힌 요청도 ledger 에 쓴다 (위협 47)");
    }
  }
  // 임차증 해제가 UPDATE 로 되돌아가면 표가 무한히 자란다(정리 크론은 시간당 200행).
  if (/UPDATE write_leases SET released_at/.test(strip(R("worker/ledger.js")))) {
    bad("worker/ledger.js 가 임차증 해제를 UPDATE 로 되돌렸다 — 요청마다 행이 쌓여 표가 자란다");
  }
}
ok("복원 금지 gate — 손으로 연 자리 0건 · 임차증 해제는 DELETE · 7판 방어 4종 유지");

// ── 11e. 주 D1 을 만지는 파일이 분류표에 다 올라와 있나 ───────────────────
// 재현(2026-08-18): §10-9-6 이 `worker/index.js` 의 쓰기 11개만 세고 있었고, 그래서
// **정리 크론이 분류 밖에 남았다.** 크론은 게이트만 읽고 임차증 없이 주 D1 을 지웠고,
// 지우는 도중에 `drainState()` 가 `drained:true` 를 답했다(T47b).
//
// ⚠️ **이 검사는 완전한 증명이 아니다.** 정규식이 세는 것은 「파일 이름이 그 절에 적혔나」뿐이고,
//    적어 놓고 임차증을 안 거는 것은 못 잡는다(그건 T47b·T47d 가 런타임으로 잡는다).
//    빠뜨림을 줄이는 장치이지, 안전의 근거가 아니다.
{
  const { readdirSync } = await import("node:fs");
  const files = [];
  for (const d of ["worker", "worker/cleanup"]) {
    for (const f of readdirSync(new URL("../" + d, import.meta.url)))
      if (f.endsWith(".js")) files.push(`${d}/${f}`);
  }
  const section = (R(STAGE3).split("#### 10-9-6.")[1] || "").split("#### 10-9-7.")[0];
  if (!section) bad(`${STAGE3} 에 §10-9-6 분류표가 없다`);
  const touching = files.filter((f) => /env\.DB|["']DB["']/.test(R(f)));
  for (const f of touching) {
    if (!section.includes(f)) {
      bad(`§10-9-6 분류표에 ${f} 가 없다 — 주 D1 을 만지는데 어느 부류인지 아무도 안 적었다`);
    }
  }
  if (touching.length < 3) bad(`주 D1 접근 파일을 ${touching.length}개만 찾았다 — 검색이 틀렸다`);
  // 낡은 현재형: 임차증이 삭제 saga 전용이라는 말은 이제 거짓이다.
  for (const [f, re, why] of [
    ["worker/ledger-schema.sql", /지금은 \*\*삭제 saga 만\*\* 딴다/, "임차증은 HTTP 요청과 정리 크론이 모두 딴다"],
    ["worker/ops.js", /^\/\/ 8개 조건이/m, "조건은 9개이고, 개수를 손으로 적으면 또 낡는다"],
    // ⚠️ 단정형만 잡는다 — "옛 주석은 「…」였다" 같은 **역사 서술은 통과**시킨다. 기록은 지우면 안 된다.
    ["worker/ops.js", /이것은 삭제 saga 의 drain 이다\.\*\*/, "온라인 workload 전체의 drain 이다"],
  ]) {
    if (re.test(R(f))) bad(`${f} 가 낡은 현재형을 말한다 — ${why}`);
  }
}
ok(`주 D1 접근 파일이 §10-9-6 분류표에 전부 등재 · 임차증 범위 낡은 문구 0건`);

// ── 12. 법률 자료가 현재 운영 사실을 담고 있나 ────────────────────────────
// 외부 검토자에게 나가는 자료다. 낡은 사실이 남으면 검토 전제가 틀어진다.
const PACKET_FACTS = [
  [/RL_KEY[^\n]*production 에 등록/, "RL_KEY 가 production 에 등록되어 있다는 사실"],
  [/providers:\s*\[\]/, "/api/ready 의 503 원인이 providers: [] 라는 사실"],
  [/rate_limits[^\n]*저장된다/, "로그인하지 않은 요청도 rate_limits 행을 만든다는 사실"],
];
{
  const t = R(PACKET);
  for (const [re, what] of PACKET_FACTS) if (!re.test(t)) bad(`${PACKET} 에 ${what} 가 없다`);
}
ok(`법률 자료가 현재 운영 사실 ${PACKET_FACTS.length}건을 담고 있다`);

// ── 12-b. **「설계만 있고 코드가 없다」가 현재형으로 되살아나지 않았나** ──
//   (2026-08-25 · 결함 B · 돌연변이 D22). 그 표현은 5판까지 이 문서에 있었고, 그 목록은
//   2026-08-18 에 전부 구현됐다. 되살아나면 외부 검토자가 **없는 것을 전제로** 검토한다.
//   ⚠️ 정정 맥락(「~라고 적혀 있었다」)은 통과시킨다 — 기록은 지우면 안 된다.
{
  const t = R(PACKET);
  const NOW_FALSE = [
    [/설계만 있고 코드가 없다/, "「설계만 있고 코드가 없다」"],
    [/아직 구현 없음/, "「아직 구현 없음」"],
    [/현재는 회원가입 절차가 없다/, "「현재는 회원가입 절차가 없다」"],
    [/internalUid/, "삭제된 함수 internalUid"],
  ];
  const lines = t.split("\n");
  for (const [re, what] of NOW_FALSE) {
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      // 앞뒤 3줄에 정정·역사 표식이 있으면 그것은 기록이다.
      const near = lines.slice(Math.max(0, i - 3), i + 4).join("\n");
      if (/정정|당시|판까지|적혀 있었다|없어졌다|삭제됐다|보존/.test(near)) continue;
      bad(`${PACKET}:${i + 1} 이 ${what} 를 현재 사실로 말한다 — 그 목록은 구현됐다`);
    }
  }
  // 반대 방향: 세 상태를 갈라 적은 절이 실제로 있어야 한다.
  for (const [re, what] of [
    [/① 로컬 코드에 구현돼 있다/, "「로컬 코드에 구현돼 있다」 구분"],
    [/② 원격에 구성되지 않았다/, "「원격에 구성되지 않았다」 구분"],
    [/③ 법률 판단이 필요하다/, "「법률 판단이 필요하다」 구분"],
    [/challenges\.cloudflare\.com/, "가입 화면이 부르는 외부 주소"],
  ]) if (!re.test(t)) bad(`${PACKET} 에 ${what} 가 없다`);
}
ok("법률 자료 — 낡은 「코드 없음」 현재형 0건 · 세 상태 구분 · 외부 요청 등재");

// ── 13. 인수인계·법률 자료의 현재형 문구가 다시 낡지 않았나 ──────────────
const handoff = R("docs/HANDOFF.md");
if (/^# 인수인계[^\n]*\(\d{4}-\d{2}-\d{2} 기준\)/m.test(handoff)) {
  bad("HANDOFF 제목에 고정된 기준일이 남아 있다 — 본문 최신 실측과 다시 충돌한다");
}
if (/^프로덕션 재배포는 2026-08-14 에 끝났다/m.test(handoff)) {
  bad("HANDOFF 가 2026-08-17 배포 뒤에도 08-14 재배포를 현재 완료 상태로 말한다");
}
if (/자동 삭제 수단이 없다/.test(R(PACKET))) {
  bad(`${PACKET} 가 다음 로그인 삭제를 설명하면서 자동 삭제 수단이 전혀 없다고 단정한다`);
}
ok("인수인계 기준일 · 배포 시점 · 정리 수단 표현이 현재 사실과 일치");

// ── 14. 4단계 마감 뒤 낡아진 「현재 상태」가 되살아나지 않았나 ────────────
//
// ⚠️ **검사 1(FORBIDDEN)과 다른 도구다.** 저기는 ±2줄 정정 맥락을 면제하는데, 실측 47.7% 의 줄이
//    그 창에 걸려 운영 상태에는 못 쓴다. 여기는 반대로 간다 — **현재 상태를 말하는 구간만** 보고,
//    면제는 **같은 줄에 역사 표시가 있을 때만** 준다. 그래서 역사 기록은 문서 어디에 있어도 통과하고,
//    「지금 이렇다」고 말하는 자리에서만 잡힌다.
//
// 왜 생겼나(2026-08-18): 결정 A′ 구현이 끝난 뒤에도 설계서 머리말·§21-0·§13-6, HANDOFF 의 현재
// 작업표, CLAUDE.md 가 「drain 방식 미선택」·「사용자 결정 대기」·「코드 0줄」·「해제된 lease 를
// 지운다」·「T6·T8 은 아직 못 막는 시험」을 **현재 사실로** 계속 말하고 있었다. 전부 코드와 반대다.
const CURRENT_REGIONS = [
  [STAGE3, "# 3단계 상세 설계", "## 개정 이력", "설계서 머리말"],
  [STAGE3, "### 13-6.", "## 14. ", "설계서 §13-6 현재 구현 매핑"],
  [STAGE3, "### 21-0.", "<!-- 현재상태:끝 -->", "설계서 §21-0 현재 상태"],
  ["docs/HANDOFF.md", "## 0. 30초 요약", "## 1. ", "HANDOFF 30초 요약"],
  ["docs/HANDOFF.md", "### 4-1.", "### 4-7.", "HANDOFF 현재 작업표"],
  ["CLAUDE.md", "### 1-1.", "## 6. 구조와 경계", "CLAUDE.md 현재 규칙"],
];
// 같은 줄이 스스로 「이건 과거다」라고 말하면 통과시킨다. **줄 단위다** — 앞뒤 줄로 번지지 않는다.
// ⚠️ **표식은 좁게 잡는다.** 처음에 `이었다|였다|그때|예전` 까지 넣었더니 돌연변이 2건이 그대로
//    통과했다 — 표 한 줄이 길면 그 안 어딘가에 과거형 서술어가 반드시 하나는 있어서, 줄 전체가
//    면제됐다. 면제는 **「이 줄은 기록이다」라고 명시한 말**에만 준다.
//    ⚠️ `그때의 기록|기록이다` 도 뺐다 — 「아래는 그때의 기록이다」로 시작하는 한 줄에
//    **현재 서술과 과거 서술이 같이 들어 있는** 표 칸이 있어서, 그 한 마디가 현재 부분까지
//    덮어 버렸다(돌연변이 M3 이 통과했다). 한 줄이 둘을 겸하면 **현재 쪽 규칙을 적용한다.**
const HISTORY_MARK = /당시|그날|역사 기록|판 시점|판 당시/;
const CURRENT_LIES = [
  [/drain[^\n]{0,40}미선택|미선택[^\n]{0,40}drain/, "전역 user-data drain 은 결정 A′ 로 구현됐다(방식 미선택 아님)"],
  [/drain[^\n]{0,40}결정 대기|결정 대기[^\n]{0,40}drain/, "drain 은 사용자 결정 대기가 아니라 구현 완료다"],
  [/코드 0줄|테스트 파일[^\n]{0,10}전부[^\n]{0,4}없다|구현 파일이 없다/, "4단계 코드·테스트는 2026-08-18 에 만들어졌다"],
  [/해제된 (lease|임차증)/, "해제는 행 DELETE 다 — 표에 남은 행은 전부 진행 중이거나 stale 이고 정리 대상이 아니다"],
  [/(lease|임차증)[^\n]{0,30}(정리 대상|지운다|청소)[^\n]{0,20}(크론|Worker)|정리[^\n]{0,20}Worker[^\n]{0,40}(lease|임차증)[^\n]{0,20}(지운다|정리한다)/,
   "정리 Worker 의 대상은 4가지이고 write_leases 는 거기 없다"],
];
for (const [f, from, to, label] of CURRENT_REGIONS) {
  const t = R(f);
  const i = t.indexOf(from), j = t.indexOf(to, i + 1);
  if (i < 0 || j < 0) { bad(`${f} 에서 「${label}」 구간을 못 찾았다 — 표식이 바뀌었으면 이 검사도 고친다`); continue; }
  const lines = t.slice(i, j).split("\n");
  lines.forEach((ln, k) => {
    if (HISTORY_MARK.test(ln)) return;                 // 스스로 과거라고 밝힌 줄
    for (const [re, why] of CURRENT_LIES)
      if (re.test(ln)) bad(`${f} 「${label}」 ${k + 1}번째 줄이 낡은 현재 상태를 말한다 — ${why}`);
    // T6 과 T8 을 **한 덩어리로 묶어** 「아직 못 막는다」고 하면 틀렸다. T6 은 통과 검사가 됐고
    // T8 만 남았다. ⚠️ 둘이 같은 줄에 있는 것 자체는 정상이다(「T6 은 통과, T8 만 실패 재현」이
    // 바로 그 모양이다) — 잡는 것은 **`T6·T8`처럼 붙여 쓴 열거**뿐이다.
    if (/T6\s*[·,]\s*T8|T6\s*(?:과|와)\s*T8/.test(ln) && /못 막는|실패 재현|아직 통과함|두 건/.test(ln))
      bad(`${f} 「${label}」 ${k + 1}번째 줄이 T6·T8 을 함께 「아직 못 막는 시험」이라 한다 — 지금 그건 T8 하나다`);
  });
}
ok(`현재 상태 구간 ${CURRENT_REGIONS.length}곳 — 낡은 drain·구현·lease·T6 서술 0건`);

// ── 15. 문서 전체에서 「drain 미구현」과 정리 대상 개수 ────────────────────
//
// 검사 14 는 **현재 상태 구간**만 본다. 그런데 같은 거짓이 구간 밖에도 흩어져 있었다(2026-08-18
// 실측 4곳): §10-9 비교표의 「금지(전역 drain 미구현)」 · 위협 38 의 「6가지 대상」 ·
// §13-6 결론의 「T6·T8 두 건」 · §14 배포 체크리스트 18번의 「전역 drain 미구현 상태에서는」.
// 앞의 셋은 구간 밖이라 검사 14 가 못 잡았다. 그래서 이 둘만 **문서 전체**에서 본다 —
// 넓게 보는 대신 **문구를 아주 좁게** 잡아 정상 서술을 걸지 않는다.
//
// 면제는 검사 14 와 같다: **같은 줄**의 명시적 역사 표식뿐이다(앞뒤 줄로 번지지 않는다).
{
  for (const f of DOCS) {
    R(f).split("\n").forEach((ln, i) => {
      if (HISTORY_MARK.test(ln)) return;
      if (/drain[^\n]{0,8}미구현|미구현[^\n]{0,8}drain/.test(ln))
        bad(`${f}:${i + 1} 「drain 미구현」 — 전역 user-data drain 은 결정 A′ 로 구현됐다. `
          + `복원 금지 사유는 §10-8-0 의 ⑤ 지금 임차증 0건 미확인 · ⑦ 옛 배포 차단 · ⑨ T8 이다`);
    });
  }
  // 정리 대상 개수는 **코드에서 읽는다.** 문서에 적은 숫자와 `JOBS` 의 길이가 어긋나면 실패한다 —
  // 사람이 양쪽을 기억해야 맞는 숫자는 언젠가 어긋난다.
  // ⚠️ **숫자를 여기 적지 않는다**(2026-08-25). 예전에는 주석에 「코드에서 읽는다」고 써 놓고
  //    실제로는 리터럴 `4` 와 비교했다 — 대상이 하나 늘자 코드·문서·검사 셋이 동시에 어긋났다.
  //    이제 개수는 `JOBS` 에서만 나오고, 문서가 그 수를 말하는지만 본다.
  const jobs = (R("worker/cleanup/index.js").match(/^\s*\["[a-z_]+",\s*"(?:DB|LEDGER)"/gm) || []).length;
  const s3t = R(STAGE3);
  if (!s3t.includes(`**삭제 대상 ${jobs}개**`)) {
    bad(`${STAGE3} 가 정리 Worker 의 「삭제 대상 ${jobs}개」를 말하지 않는다 — `
      + `JOBS 는 ${jobs}개다(pending 집계는 삭제가 아니라 세지 않는다)`);
  }
  for (const m of s3t.matchAll(/^.*?(\d)가지 대상.*$/gm)) {
    if (HISTORY_MARK.test(m[0])) continue;
    if (Number(m[1]) === jobs) continue;
    bad(`${STAGE3} 「${m[1]}가지 대상」 — 정리 Worker 는 **삭제 대상 ${jobs}개 + pending 경보 집계 1개**다. `
      + `해제된 lease 는 대상이 아니다(해제가 행 DELETE 라 남은 행은 전부 진행 중이거나 stale)`);
  }
}
ok("drain 미구현 서술 0건 · 정리 대상 개수가 코드(JOBS)에서 파생돼 문서와 일치");

// ── 16. 2단계 결정서의 「현재 상태」가 따로 낡지 않았나 ────────────────────
//
// 재현(2026-08-20): `STAGE2` 는 검사 7의 `NOW_FILES` 에도, 검사 14의 `CURRENT_REGIONS` 에도
// 없었다. 그래서 4단계가 로컬로 끝나고 설계서가 7판이 된 뒤에도 이 문서는 **「3단계 6판 ·
// 4단계 미착수 · 회원가입 코드가 한 줄도 없다 · 엣지 캐시 내부 파일 7개 미해결」**을 현재
// 사실로 말하고 있었고, **test-docs 는 통과했다.** 결정서는 다음 사람이 「지금 무엇이
// 확정됐나」를 보러 오는 문서라, 여기가 낡으면 결정 자체가 낡은 것으로 읽힌다.
//
// 면제는 검사 14·15 와 같다 — **같은 줄**의 명시적 역사 표식뿐이다.
{
  const t2 = R(STAGE2);
  const i = t2.indexOf(NOW0), j = t2.indexOf(NOW1);
  if (i < 0 || j < i) bad(`${STAGE2} 에 현재상태 블록이 없다 — 상단 갈래표가 언제 낡았는지 알 수 없다`);
  else {
    const now = t2.slice(i, j);
    // 상단 갈래표는 **설계서의 현재 판**과 4단계의 실제 상태를 말해야 한다.
    if (!new RegExp(`${EDITION}판`).test(now))
      bad(`${STAGE2} 상단 갈래표가 설계서 ${EDITION}판을 말하지 않는다`);
    // ⚠️ **줄 단위로 본다.** 표 한 칸을 `[^|\n]*` 로 이으려 하면 셀 경계(`|`)가 끊어서
    //    「4단계 구현 | **미착수**」 같은 실제 회귀를 그대로 통과시킨다(돌연변이 M9 로 확인).
    for (const ln of now.split("\n")) {
      if (!/4단계|구현/.test(ln)) continue;
      for (const [re, why] of [
        [/미착수|착수하지 않았다|착수 조건 충족 후/, "4단계는 2026-08-18 에 착수해 로컬로 끝났다"],
        [/코드가 한 줄도 없다|코드 0줄/, "4단계 코드는 저장소에 있다"],
      ]) if (re.test(ln)) bad(`${STAGE2} 현재상태 블록 — ${why}\n      "${ln.trim().slice(0, 90)}"`);
    }
    // 「끝났다」만 적고 남은 것을 안 적으면 그것도 거짓이다.
    // ⚠️ **2026-08-22 에 「원격 반영 0건」에서 바꿨다** — 그날 안전 동기화 배포가 실제로 됐다.
    //    지금 요구하는 것은 **계정 인프라가 미실행이라는 사실**이다(그게 「출시 안 됨」의 근거다).
    for (const [re, what] of [
      [/계정 인프라는? (하나도 )?(안|미)|계정 인프라 미실행|계정 인프라는 미실행/, "계정 인프라가 미실행이라는 사실"],
      [/No-Go/, "출시 판정"],
    ]) if (!re.test(now)) bad(`${STAGE2} 현재상태 블록에 ${what} 가 없다`);
  }
  // §17(출시 No-Go 조건)·§20(최종 판정)은 블록 밖이라 따로 본다. 이미 닫힌 항목을
  // ❌ 로 남겨 두면 「아직 남았다」로 읽혀 다음 사람이 같은 일을 또 한다.
  const sec = (from, to) => t2.slice(t2.indexOf(from), t2.indexOf(to));
  const s17 = sec("## 17. 공개 출시 No-Go 조건", "## 18. ");
  for (const [re, why] of [
    [/privacy\.html 불일치 8건[^|\n]*\|\s*❌/, "privacy.html 불일치 8건은 2026-08-18 에 해소됐다"],
    [/엣지 캐시 내부 파일 7개[^|\n]*\|\s*❌/, "옛 엣지 캐시 7개는 2026-08-19 실측으로 닫혔다"],
  ]) if (re.test(s17)) bad(`${STAGE2} §17 — ${why}`);
  // 엣지 남용 방어는 **반대로** 열려 있어야 한다(위협 50). 닫힌 것으로 적으면 그게 거짓이다.
  if (!/남용 방어/.test(s17)) bad(`${STAGE2} §17 에 엣지 남용 방어 항목이 없다 — 계정 라우트가 그 때문에 닫혀 있다`);
  const s20 = sec("## 20. 최종 판정", "## 21. ");
  s20.split("\n").forEach((ln) => {
    if (HISTORY_MARK.test(ln) || /⛔/.test(ln)) return;
    if (/(\d+)판/.test(ln) && +/(\d+)판/.exec(ln)[1] < EDITION)
      bad(`${STAGE2} §20 이 낡은 판(${/(\d+)판/.exec(ln)[1]}판)을 현재 설계서로 말한다 — 지금은 ${EDITION}판이다`);
    if (/4단계[^\n]*(미착수|조건이 채워진 뒤에 시작)/.test(ln))
      bad(`${STAGE2} §20 이 4단계를 아직 시작 전이라고 말한다 — 로컬 구현은 끝났다`);
  });
}
ok("2단계 결정서 — 상단 갈래표 · §17 · §20 이 현재 사실과 일치");

// ── 17. 2026-08-22 재검증 이후의 「지금 사실」 아홉 가지 ────────────────────
//
// 왜 아홉을 따로 재나: 이 날 하루에 **원격 상태가 두 번 바뀌었고**(안전 동기화 배포 · 옛 배포
// 15개 삭제) **로컬 코드도 바뀌었는데 그것만 배포하지 않았다.** 셋을 한 문장으로 요약하면
// 반드시 한쪽이 거짓이 된다 — 「배포했다」로 읽으면 계정이 열린 줄 알고, 「아무것도 안 했다」로
// 읽으면 옛 배포가 남아 있는 줄 안다. 그래서 **아홉을 각각** 요구한다.
//
// ⚠️ 각 항목은 **어느 문서든 한 곳에만** 있으면 된다. 같은 사실을 모든 문서에 복사시키면
//    다음 사람이 한 곳만 고치고 나머지를 낡게 만든다.
{
  const all = DOCS.map((f) => [f, R(f)]);
  const anywhere = (re) => all.some(([, t]) => re.test(t));
  const NINE = [
    [new RegExp(`배포\\s*\`?${LIVE.deploy}\`?`), `① 안전 동기화 배포(${LIVE.deploy})가 실행됐다는 기록`],
    [/ledger D1 (미생성|을 만들지)|계정 인프라는? (하나도 )?(안|미)/,
     "② 계정 인프라(ledger D1·0005·시크릿·정리 Worker)는 원격 미실행이라는 사실"],
    [/8e16c92e/, "③ 옛 배포 폐쇄 결과 — 남은 preview(8e16c92e)"],
    [/위협 57~60|T73~T76/, "④ 공식 4단계 전체 재검증 결과(위협 57~60 · T73~T76)"],
    [new RegExp(`source\\s*\\*?\\*?\`${LIVE.source}\``),
     `⑤ 배포된 source 가 무엇인지(${LIVE.source})`],
    [/2026년 9월/, "⑥ 도메인·WAF 의 예정 시점(2026년 9월)"],
    [/공개 출시 No-Go[^\n]{0,20}폐쇄 베타 No-Go|폐쇄 베타 No-Go/,
     "⑦ 공개 출시와 폐쇄 베타가 모두 No-Go 라는 판정"],
    [/legacy KV 삭제는? (여기서 )?제외|KV 삭제[^\n]{0,20}제외/,
     "⑧ legacy KV 삭제는 이번 범위에서 제외라는 사실"],
    [/테스트가 전부 통과하는 것은 출시 승인이 아니다|개수(와 문서 일치)?는? 완료의 근거가 아니다/,
     "⑨ 테스트 통과가 출시 승인이 아니라는 문장"],
  ];
  for (const [re, what] of NINE) if (!anywhere(re)) bad(`문서 어디에도 ${what} 가 없다`);

  // ⛔ 반대 방향도 막는다 — 이번에 실행한 것을 「안 했다」고 적으면 다음 사람이 옛 배포가
  //    남아 있는 줄 알고 같은 일을 또 한다. 역사 표식이 같은 줄에 있으면 면제다.
  for (const [f, t] of all) {
    t.split("\n").forEach((ln, i) => {
      if (HIST.test(ln)) return;
      for (const [re, why] of [
        [/원격은 아무것도 (하지 않았다|안 했다)/, "안전 동기화 배포와 옛 배포 삭제는 실행됐다"],
        [/옛 배포[^\n]{0,20}(그대로 남|지우지 않았다|삭제 0건)/, "옛 배포 15개는 2026-08-22 에 지웠다"],
      ]) if (re.test(ln)) bad(`${f}:${i + 1} — ${why}\n      "${ln.trim().slice(0, 90)}"`);
    });
  }

  // 그리고 **「지웠다」를 「닫혔다」로 바꿔 적지 않았나.**
  // ⚠️ **2026-08-23 에 기준이 바뀌었다.** 그전에는 「아직 401 이다」를 요구했는데, 그날
  //    프리뷰 액세스로 15개가 전부 302 → Access 가 됐다. 그렇다고 **404 가 된 것은 아니다** —
  //    배포는 여전히 존재하고 Access 뒤에서 실행될 수 있으며, 끄면 다시 401 이다.
  //    그래서 요구를 「아직 답한다」에서 **「404 가 아니다」**로 옮긴다. 이건 Access 를 켜든
  //    끄든 참이고, 「지웠으니 사라졌다」는 오독만 정확히 막는다.
  if (!anywhere(/404\s*(가|는)?\s*아니|404\s*가 아니다|삭제[^\n]{0,40}(계속 답|여전히|아직 닫히지)/))
    bad("옛 배포 주소가 **404 가 아니라는** 사실이 문서 어디에도 없다 — 「지웠다 = 사라졌다」로 읽힌다");
}
ok("2026-08-22 이후의 현재 사실 9종 · 반대 방향 서술 0건");

// ── 18. **모순** — 같은 자리에서 서로 어긋나는 두 서술 (2026-08-22 · 독립 검토) ──
//
// 검사 17 은 「이 문장이 있나」를 봤다. 그것만으로는 부족하다 — **있어야 할 문장과 있으면 안 되는
// 문장이 같은 구간에 함께 있어도** 통과하기 때문이다. 실제로 그런 상태가 있었다:
// 「A안 확정」과 「무엇을 붙일지 사용자 결정 대기」가 같은 문서에 나란히 있었다.
// 여기서는 **짝**을 본다.
{
  const all = DOCS.map((f) => [f, R(f)]);
  const nowBlock = (t) => {
    const i = t.indexOf(NOW0), j = t.indexOf(NOW1);
    return i >= 0 && j > i ? t.slice(i, j) : null;
  };

  // ① **엣지 방어는 A안으로 이미 결정됐다**(사용자 결정 1 · 2026-08-22). 그러므로 현재 상태
  //    구간에 「무엇을 붙일지 대기」류가 남아 있으면 그 자체가 거짓이다 — 「확정」과 나란히
  //    있는지와 무관하게 막는다(둘 다 지워 버리는 회귀도 아래 ①-b 가 잡는다).
  //    ⚠️ 「…가 아니다」로 정정하는 문장은 면제한다(규칙을 적는 것이 벌이 되면 안 된다).
  const PENDING_RE = /무엇을 붙일지[^\n]{0,20}(사용자 )?결정 대기|A·B·C 중[^\n]{0,10}대기|선택 대기|어느 것을 붙일지[^\n]{0,10}대기/;
  for (const [f, t] of all) {
    const now = nowBlock(t);
    if (!now) continue;
    now.split("\n").forEach((ln) => {
      if (!PENDING_RE.test(ln)) return;
      if (/가 아니다|아니다\.|정정/.test(ln)) return;
      bad(`${f} 현재 상태에 「선택 대기」가 남아 있다 — 엣지 방어는 A안으로 확정됐다\n      "${ln.trim().slice(0, 90)}"`);
    });
  }
  // ①-b **반대 방향.** 결정 자체가 문서 어디에도 없으면 그것도 낡은 상태다.
  if (!all.some(([, t]) => /A안[^\n]{0,30}(확정|결정)/.test(t)))
    bad("엣지 방어가 A안으로 확정됐다는 사실이 문서 어디에도 없다");

  // ② 「원격 0건」류와 「실제 배포 완료」가 **둘 다 현재형**으로 있으면 안 된다.
  for (const [f, t] of all) {
    t.split("\n").forEach((ln, i) => {
      if (HIST.test(ln) || /(됐|했|였|았|었)다/.test(ln)) return;
      if (/원격 (반영 )?0건|배포 0건|원격은 아무것도/.test(ln) && (RE_LIVE.test(ln) || /8e16c92e/.test(ln)))
        bad(`${f}:${i + 1} 같은 줄이 「원격 0건」과 실제 배포를 함께 말한다\n      "${ln.trim().slice(0, 90)}"`);
    });
  }

  // ③ 「옛 배포 폐쇄/차단 완료」와 「삭제한 주소가 아직 응답」이 함께 있으면 안 된다.
  //    ⛔ **제어면 삭제와 공개 URL 폐쇄는 다른 사건이다.** 같은 완료 표시로 합치면
  //       다음 사람이 「끝났다」로 읽고 재측정을 건너뛴다.
  {
    // 「아직 열려 있다」의 형태는 시점에 따라 둘이다 — 401 로 답하거나(Access 끄기 전),
    // Access 로 막혔지만 **404 는 아니거나**(지금). 둘 중 하나는 반드시 적혀 있어야 한다.
    const stillUp = all.some(([, t]) =>
      /(삭제[^\n]{0,40}(계속 답|여전히|아직 닫히지)|「지웠다」(를)? 「닫혔다」|공개 URL 폐쇄[^\n]{0,10}(미완료|❌)|404\s*(가|는)?\s*아니)/.test(t));
    // ⚠️ **앞뒤 한 줄까지 창으로 본다.** 「…를 아직 쓰지 않는다 —」 다음 줄에 금지 표현을
    //    나열하는 문장이 실제로 있었다. 한 줄만 보면 그 나열을 주장으로 읽는다.
    for (const [f, t] of all) {
      const lines = t.split("\n");
      lines.forEach((ln, i) => {
        if (HIST.test(ln)) return;
        // ⚠️ **「」 안에 인용된 것은 주장이 아니다.** 「다음 표현을 아직 쓰지 않는다 —
        //    「옛 배포 폐쇄 완료」…」 처럼 **금지 표현을 나열하는 문장**이 실제로 있다.
        //    창(window)으로 면제하면 진짜 회귀까지 같이 빠져나가므로(돌연변이 C3 로 확인),
        //    인용 부호를 직접 본다.
        // 인용(「…」) 안은 **주장이 아니라 인용**이므로 통째로 떼고 본다.
        const said = ln.replace(/「[^」]*」/g, "");
        const m = /옛 배포[^\n]{0,20}(폐쇄|차단)\s*완료|조건 ⑦[^\n]{0,10}충족/.exec(said);
        if (!m) return;
        // ⚠️ **부정은 그 주장 바로 옆에 있어야 면제다.** 줄 전체에서 「아니」를 찾으면
        //    같은 줄 다른 문장의 부정이 진짜 회귀를 덮는다(돌연변이 C3 로 확인).
        const near = said.slice(Math.max(0, m.index - 20), m.index + m[0].length + 20);
        if (/아니|미충족|미완료|않는다|못|안 /.test(near)) return;
        bad(`${f}:${i + 1} 「옛 배포 폐쇄/차단 완료」라고 말한다 — 삭제한 주소가 아직 응답 중이다\n      "${ln.trim().slice(0, 90)}"`);
      });
    }
    if (!stillUp)
      bad("삭제한 배포 주소의 현재 상태(아직 401 인가 · Access 로 막혔지만 404 는 아닌가)를 말하는 문장이 어디에도 없다");
  }

  // ④ **판이 올랐는데 공식 범위가 낡은 T 번호로 끝나면 안 된다.**
  //    설계서의 최대 T 번호를 원본으로 삼아, 현재 상태 구간이 그보다 작은 범위를 말하는지 본다.
  {
    const maxT2 = Math.max(...[...R(STAGE3).matchAll(/\bT(\d+)\b/g)].map((m) => +m[1]));
    for (const [f, t] of all) {
      const now = nowBlock(t);
      if (!now) continue;
      for (const m of now.matchAll(/T1~T(\d+)/g)) {
        if (+m[1] !== maxT2)
          bad(`${f} 현재 상태가 공식 범위를 "${m[0]}" 라고 말한다 — 설계서의 최대는 T${maxT2} 다`);
      }
    }
  }

  // ⑤ 제어면 삭제와 공개 URL 폐쇄가 **같은 문장에서 하나의 완료**로 합쳐지지 않았나.
  for (const [f, t] of all) {
    const lines = t.split("\n");
    lines.forEach((ln, i) => {
      if (HIST.test(ln)) return;
      const deleted = /15개[^\n]{0,10}삭제|deployment delete|제어면[^\n]{0,10}삭제/.test(ln);
      const closed = /(폐쇄|차단)\s*(완료|됐다)|404 가 됐다/.test(ln);
      // 같은 규칙 — 부정은 **주장 근처**에 있어야 면제다.
      const cm = /(폐쇄|차단)\s*(완료|됐다)|404 가 됐다/.exec(ln);
      const cnear = cm ? ln.slice(Math.max(0, cm.index - 20), cm.index + cm[0].length + 20) : "";
      if (deleted && closed && !/아직|미완료|아니|❌|않는다/.test(cnear))
        bad(`${f}:${i + 1} 제어면 삭제와 공개 URL 폐쇄를 하나의 완료로 합쳤다\n      "${ln.trim().slice(0, 90)}"`);
    });
  }
}
ok("모순 5종 — 「확정 vs 대기」 · 「0건 vs 배포」 · 「폐쇄 완료 vs 응답 중」 · 낡은 T 범위 · 삭제≠폐쇄");

// ── 19. **운영현황** — 「지금」이라고 말하는 자리의 원격 실측값이 낡지 않았나 ──────
//
// 재현(2026-08-22 후속): 검사 7·14·17·18 이 전부 통과하는 상태에서 `docs/HANDOFF.md` §2
// 「지금 서 있는 자리」 표가 **여섯 가지를 낡은 채로** 말하고 있었다 —
// production 시크릿 「두 개」(`READY_KEY` 가 빠졌다) · 원격 migration 「적용 대기 0건」
// (`0005` 가 대기 중이다) · 라이브 `f72f5225`(지금은 `19e69dee`) · `rate_limits` 5행 ·
// 새 시크릿 「3개」 · preview 시크릿을 production 목록에서 **추정**한 서술.
// **왜 못 잡았나**: 검사 14 의 `CURRENT_REGIONS` 는 HANDOFF 에서 §0 과 §4-1~4-7 만 봤고,
// 검사 7 의 `현재상태` 블록은 §0 안에 있다. §2 는 **둘 사이에 끼여 어느 검사에도 안 걸렸다.**
// 같은 날 `SECURITY_RELEASE_CHECKLIST.md` 의 「**옛 공개 배포 폐쇄** … 완료」도 통과했다 —
// 검사 18-③ 의 정규식이 `옛 배포` 를 **붙여 쓴 형태로만** 찾았고(「옛 **공개** 배포」를 놓쳤다),
// `폐쇄` 와 `완료` 사이의 `** | **` 를 `\s*` 로 이을 수 없었다.
//
// 고친 방법 두 가지:
//   ① **범위를 넓힌다.** 「현재상태」·「운영현황」 블록에 더해, **제목이 「지금」·「현재」라고
//      말하는 절**을 전부 현재 구간으로 본다. 자동검사 대상이 되거나, 줄마다 명시적 역사
//      표식을 달거나 둘 중 하나다 — 「검사 밖에 있는 현재 서술」이 없어진다.
//   ② **값을 파생시킨다.** 판 번호는 `EDITION`, T 범위·위협 범위·결함 합계는 설계서,
//      옛 배포 해시는 HANDOFF 의 삭제 목록에서 읽는다. 손으로 적은 숫자는 반드시 낡는다.
{
  const OPS0 = "<!-- 운영현황:시작 -->", OPS1 = "<!-- 운영현황:끝 -->";

  // 파생값 — 문서가 아니라 **원본**에서 읽는다.
  const s3 = R(STAGE3);
  const maxT3 = Math.max(...[...s3.matchAll(/\bT(\d+)\b/g)].map((m) => +m[1]));
  // 위협 모델 표의 행 번호(`| **63** |`)가 위협 번호의 원본이다.
  // 제목이 「[갈래]」로 시작하는 줄은 설계가 미리 적은 위협이다(95 부터 · 2026-12-23 합침) — 재감사가 재현한 수에 넣지 않는다.
  const maxThreat = Math.max(...[...s3.matchAll(/^\|\s*\*\*(\d+)\*\*\s*\|(?!\s*\*\*\[)/gm)].map((m) => +m[1]));
  // 재감사 결함은 위협 39 부터 이어져 있다(6판 §0-6 이 39 에서 시작한다).
  const FIRST_REAUDIT_THREAT = 39;
  const defects = maxThreat - FIRST_REAUDIT_THREAT + 1;
  // 6판부터 판마다 완료 판정이 한 번씩 철회됐다 — 「n 판 연속」의 원본은 `EDITION` 이다.
  const streak = EDITION - 5;

  // 지운 배포 해시 목록도 문서가 아니라 **HANDOFF 의 삭제 기록**에서 읽는다.
  const handoffT = R("docs/HANDOFF.md");
  const delBlock = /\*\*삭제한 15개\*\*:([\s\S]{0,400}?)\n\n/.exec(handoffT);
  const DELETED = delBlock ? [...delBlock[1].matchAll(/`([0-9a-f]{8})`/g)].map((m) => m[1]) : [];
  if (DELETED.length !== 15)
    bad(`HANDOFF 의 「삭제한 15개」 목록에서 해시 ${DELETED.length}개를 읽었다 — 15개여야 한다`);

  // ── 19-a. 현재를 말하는 구간을 **전부** 모은다 ──────────────────────────
  // 표식 블록 + 제목이 「지금·현재」인 절. 어느 쪽에도 안 들어가는 현재 서술이 없어야 한다.
  const scopes = [];   // [파일, 라벨, 텍스트]
  const blockOf = (t, a, b) => {
    const i = t.indexOf(a); if (i < 0) return null;
    const j = t.indexOf(b, i + 1); return j > i ? t.slice(i, j) : null;
  };
  for (const f of DOCS) {
    const t = R(f);
    for (const [a, b, lab] of [[NOW0, NOW1, "현재상태 블록"], [OPS0, OPS1, "운영현황 블록"]]) {
      const s = blockOf(t, a, b);
      if (s) scopes.push([f, lab, s]);
    }
    // 제목이 스스로 「지금·현재」라고 말하는 절. 다음 같은 깊이 이상의 제목까지가 그 절이다.
    const lines = t.split("\n");
    lines.forEach((ln, i) => {
      const h = /^(#{2,4})\s+(.*(?:지금|현재).*)$/.exec(ln);
      if (!h) return;
      if (HIST.test(h[2])) return;                       // 제목이 스스로 역사라고 밝힌 절
      let end = lines.length;
      for (let k = i + 1; k < lines.length; k++) {
        const h2 = /^(#{1,4})\s/.exec(lines[k]);
        if (h2 && h2[1].length <= h[1].length) { end = k; break; }
      }
      const body = lines.slice(i, end).join("\n");
      // 운영 사실을 말하지 않는 절(설계 서술·금지 규칙 등)은 대상이 아니다.
      if (!/배포|시크릿|secret|migration|pages\.dev|D1 (생성|목록)/.test(body)) return;
      scopes.push([f, `「${h[2].slice(0, 34)}」 절`, body]);
    });
  }
  if (!scopes.some(([f, lab]) => f === "docs/HANDOFF.md" && lab === "운영현황 블록"))
    bad(`docs/HANDOFF.md 에 운영현황 블록(${OPS0})이 없다 — 원격 실측값의 원본이 사라졌다`);

  // ── 19-b. 그 구간들이 낡은 원격 사실을 말하지 않는가 ────────────────────
  //
  // 면제는 셋뿐이고 전부 **줄 안에서 스스로 밝힌 것**이다(앞뒤 줄로 번지지 않는다):
  //   · 「당시 사실」·「역사 기록」 — 그 줄이 스스로 과거라고 밝힌 경우
  //
  // ⛔ **여기서는 `HIST` 를 쓰지 않는다.** `HIST` 에는 ⛔ 가 들어 있는데, 이 저장소는 ⛔ 를
  //    「위험·차단」 강조로 문서 전체에서 쓴다 — 역사 표식이 아니다. 실제로 운영현황의
  //    시크릿 행이 「⛔ 아직 없는 값 5개」라고 적고 있어서, 그 한 글자가 **같은 행의 현재
  //    서술까지 통째로 면제**시켰다(돌연변이 D03 이 그 상태로 살아남았다).
  //   · **닫힌 체크리스트 행**(`| ~~P0~~ ✅ |`) — 취소선이 곧 「이건 지난 항목이다」라는 표식이다
  //   · 인용(「…」) — 금지 문구를 **나열하는** 문장은 주장이 아니다
  // 취소선은 표의 첫 칸에도, 번호 칸 다음에도 온다(`| ~~18~~ …` · `| 7 | ~~…~~ ✅ |`).
  const HIST_ONLY = /당시 사실|역사 기록/;
  const CLOSED_ROW = /^\s*\|(\s*[^|]{0,16}\|)?\s*~~/;
  for (const [f, lab, text] of scopes) {
    const marked = (ln) => HIST_ONLY.test(ln) || CLOSED_ROW.test(ln);
    text.split("\n").forEach((raw0) => {
      // 취소선은 **줄 전체**의 표식이다 — 닫힌 행은 통째로 지난 항목이다.
      if (CLOSED_ROW.test(raw0)) return;
      // ⚠️ **「당시 사실」은 그 뒤쪽만 면제한다**(2026-09-02 · 돌연변이 D01 이 살아남아 드러났다).
      //    전에는 줄 단위라, 한 줄이 「현재 라이브는 X 다 … ⚠️ 당시 사실 — 그때는 Y 였다」로
      //    이어지면 그 한 마디가 **같은 줄 앞쪽의 현재 주장까지** 면제시켰다. 배포 기록을
      //    적으면서 실제로 그 모양이 됐고, 지운 배포를 라이브라고 적어도 안 걸렸다.
      //    ⛔ **D03 때와 같은 무늬다** — 그때는 문서를 고쳤고 이번에는 검사를 고친다.
      const cut = raw0.search(HIST_ONLY);
      const raw = cut < 0 ? raw0 : raw0.slice(0, cut);
      if (!raw.trim()) return;
      const ln = raw.replace(/「[^」]*」/g, "");
      const say = (why) => bad(`${f} ${lab} 이 낡은 운영 사실을 말한다 — ${why}\n      "${raw.trim().slice(0, 100)}"`);

      // ① 지운 배포를 **현재 라이브**라고 말하면 안 된다.
      //    ⚠️ 「…가 라이브에서 403 이었다」처럼 라이브라는 말이 다른 뜻으로 쓰인 줄이 있다.
      //       그래서 **주장과 해시가 서로 60자 안에 붙어 있을 때만** 잡는다. 60 인 이유는
      //       「| **라이브 (production)** | **배포 `<해시>`**」 한 칸이 그만큼 길기 때문이다 —
      //       30자로 뒀더니 바로 그 행의 돌연변이 D01 이 살아남았다. 반대쪽 오탐인
      //       「배포 `774015e9` … 가 라이브에서 403」은 둘 사이가 90자라 안 걸린다.
      for (const c of ln.matchAll(/라이브|현재 production|현재 배포|지금 (도는|올라간)/g)) {
        const near = ln.slice(Math.max(0, c.index - 60), c.index + 60);
        for (const h of DELETED)
          if (near.includes(h)) say(`\`${h}\` 는 2026-08-22 에 지운 배포다. 현재 production 은 \`${LIVE.deploy}\` 다`);
      }

      // ② 원격 migration 「대기 0건」. 저장소에 `0005` 가 있고 문서가 미적용이라고 말하는 한 거짓이다.
      if (/(적용\s*)?대기\s*\*{0,2}\s*0\s*건/.test(ln)) say("원격 `0005` 가 적용 대기 중이다(대기 0건이 아니다)");

      // ③ production 시크릿을 「두 개」라고 세거나 `READY_KEY` 를 빼면 안 된다.
      if (/시크릿[^\n]{0,24}\(?production\)?|production[^\n]{0,24}시크릿/.test(ln)) {
        if (/(두 개|2개|둘뿐|두개)/.test(ln)) say("production 시크릿은 `READY_KEY`·`RL_KEY`·`STATE_KEY` 세 개다");
        if (/등록|목록|있다/.test(ln) && !/READY_KEY/.test(ln))
          say("production 시크릿 목록에 `READY_KEY` 가 없다(2026-08-22 등록됨)");
      }
    });

    // ── 판 번호 · T 범위 · 위협 범위 · 결함 합계 · 연속 판수 ──────────────
    // ⚠️ **줄이 아니라 구간 전체로 본다.** 이 넷은 한 문장이 두 줄에 걸쳐 있는 일이 잦아서
    //    (실제로 「결함 25건을 / 차례로 재현했다」가 그렇다) 줄 단위로 재면 놓친다.
    //    대신 **주장 문형을 아주 좁게** 잡아 서술형 문장을 걸지 않는다.
    const prose = text.split("\n").filter((ln) => !marked(ln)).join(" ").replace(/「[^」]*」/g, "");
    const sayS = (why) => bad(`${f} ${lab} 이 낡은 운영 사실을 말한다 — ${why}`);

    // ④ 「설계 N판 완료」가 현재 판정으로 쓰였는가. **더 높은 판을 같이 말하면 서술형**이라 넘어간다.
    const maxSaid = Math.max(0, ...[...prose.matchAll(/(\d+)판/g)].map((m) => +m[1]));
    for (const m of prose.matchAll(/설계\s*\*{0,2}(\d+)판\s*\*{0,2}\s*완료/g))
      if (+m[1] < EDITION && maxSaid < EDITION)
        sayS(`설계서는 ${EDITION}판이다 — "${m[0]}" 는 낡았다`);

    // ⑤ 공식 테스트 명세의 범위.
    for (const m of prose.matchAll(/(?:명세|범위|테스트)[^.。]{0,24}T1~T(\d+)|T1~T(\d+)[^.。]{0,16}(?:명세|구현 매핑)/g)) {
      const v = +(m[1] ?? m[2]);
      if (v !== maxT3) sayS(`테스트 명세의 최대는 T${maxT3} 다 — "T1~T${v}" 는 낡았다`);
    }
    // ⑥ 재감사 위협 범위.
    for (const m of prose.matchAll(/위협\s*\*{0,2}39~(\d+)/g))
      if (+m[1] !== maxThreat) sayS(`위협 번호의 최대는 ${maxThreat} 이다 — "${m[0]}" 는 낡았다`);
    // ⑦ 재감사 결함 **합계**. 판별 문형은 「차례로 재현」과 「4+5+…건」 둘뿐이다.
    for (const m of prose.matchAll(/결함\s*\*{0,2}(\d+)\s*\*{0,2}건을?\s*\*{0,2}\s*차례로 재현/g))
      if (+m[1] !== defects) sayS(`재감사 결함 합계는 ${defects}건이다(위협 ${FIRST_REAUDIT_THREAT}~${maxThreat}) — "${m[1]}건" 는 낡았다`);
    for (const m of prose.matchAll(/결함\s*((?:\d\+)+\d)건/g)) {
      const sum = m[1].split("+").reduce((a, b) => a + +b, 0);
      if (sum !== defects) sayS(`재감사 결함 합계는 ${defects}건인데 "${m[0]}" 는 ${sum}건이다`);
    }
    // ⑧ 완료 판정이 철회된 판수. 6판부터 이어졌으므로 `EDITION` 에서 파생한다.
    const W = { 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9 };
    for (const m of prose.matchAll(/([가-힣]+|\d+)\s*판\s*연속/g)) {
      const v = W[m[1]] ?? (/^\d+$/.test(m[1]) ? +m[1] : null);
      if (v !== null && v !== streak)
        sayS(`완료 판정이 철회된 것은 6판부터 ${EDITION}판까지 ${streak}판 연속이다 — "${m[0].trim()}" 는 낡았다`);
    }
  }

  // ── 19-c. **제어면 삭제 ≠ 공개 URL 폐쇄.** 두 사실이 서로 다른 줄에 있어야 한다 ──
  // ⚠️ 검사 18-③·⑤ 를 여기서 **넓힌다.** 저기는 `옛 배포` 를 붙여 쓴 형태만 찾았고
  //    `폐쇄`·`완료` 사이의 `** | **` 를 넘지 못했다 — 「**옛 공개 배포 폐쇄** | **완료」가
  //    그대로 통과했다. 수식어와 강조·표 구분자를 넘어서 본다.
  const CLOSED_CLAIM = /옛[^\n]{0,12}배포[^\n]{0,24}(폐쇄|차단)[\s*|:—·-]{0,10}(완료|됐다|끝났다)/;
  for (const f of DOCS) {
    R(f).split("\n").forEach((ln, i) => {
      const said = ln.replace(/「[^」]*」/g, "");         // 인용은 주장이 아니다
      const m = CLOSED_CLAIM.exec(said);
      if (!m) return;
      // ⚠️ **면제는 전부 「주장 바로 옆」에서만 본다**(2026-08-23). 전에는 시점 표식과 ⛔ 를
      //    **줄 전체**에서 찾아 면제했는데, 체크리스트 18번처럼 긴 표 행은 머리에 현재형 판정을
      //    적고 꼬리에 「당시 실측」을 함께 담는다 — 꼬리 하나가 머리의 거짓을 덮었고,
      //    돌연변이 D05 가 그렇게 살아남았다(실측 2회). ⛔ 도 같은 이유로 쓰지 않는다:
      //    경고 기호가 한 번이라도 나오면 줄이 통째로 빠져나갔다.
      const near = said.slice(Math.max(0, m.index - 24), m.index + m[0].length + 24);
      if (/아니|미완료|미충족|않는다|못|안 |부분|제어면|당시|역사 기록/.test(near)) return;
      bad(`${f}:${i + 1} 「옛 공개 배포 폐쇄 완료」라고 말한다 — 제어면에서만 지웠고 공개 URL 은 아직 401 이다\n      "${ln.trim().slice(0, 100)}"`);
    });
  }
  // 두 사실이 **각각** 있어야 한다. 하나로 합치면 다음 사람이 재측정을 건너뛴다.
  {
    const ops = blockOf(handoffT, OPS0, OPS1) || "";
    const rows = ops.split("\n");
    // ⛔ **세 사건이다**(2026-08-23 확장): ① 제어면 삭제 ② 공개 접근 차단(Access) ③ 404.
    //    ①은 2026-08-22, ②는 2026-08-23 에 됐고 **③은 아직이다.** 어느 둘도 한 행에 합치지 않는다 —
    //    합치는 순간 다음 사람이 「끝났다」로 읽고 재측정을 건너뛴다.
    const ctlRow = rows.find((r) => /제어면/.test(r) && /삭제/.test(r) && /(✅|완료)/.test(r));
    const accRow = rows.find((r) => /공개 (URL|접근)/.test(r) && /Access/.test(r));
    if (!ctlRow) bad("HANDOFF 운영현황에 「옛 배포 — 제어면 삭제 완료」 행이 없다");
    if (!accRow) bad("HANDOFF 운영현황에 「옛 배포 — 공개 접근을 Access 로 차단」 행이 없다");
    if (accRow && !/404\s*(가|는)?\s*아니/.test(accRow))
      bad("HANDOFF 운영현황의 공개 접근 행이 **404 가 아니라는** 사실을 말하지 않는다 — Access 차단을 삭제로 오독하게 된다");
    if (accRow && !/가역|되돌|끄면/.test(accRow))
      bad("HANDOFF 운영현황의 공개 접근 행이 **가역적이라는** 사실을 말하지 않는다 — 끄면 다시 401 이다");
    if (ctlRow && accRow && ctlRow === accRow)
      bad("HANDOFF 운영현황이 제어면 삭제와 공개 접근 차단을 **한 행**에 합쳤다 — 다른 사건이므로 행을 나눈다");
  }

  // ── 19-d. 운영현황 블록이 반드시 담아야 할 실측 사실 ──────────────────────
  {
    const ops = blockOf(handoffT, OPS0, OPS1) || "";
    for (const [re, what] of [
      [/READY_KEY/, "production 시크릿 목록의 `READY_KEY`"],
      [/`?0005[^\n]{0,60}(대기|미적용)/, "원격 `0005` 가 적용 대기라는 사실"],
      [RE_LIVE, "현재 production 배포"],
      [/preview[^\n]{0,60}0개|0개[^\n]{0,60}preview/, "preview 시크릿이 0개라는 **직접 조회** 결과"],
      [/KST/, "원격을 언제 쟀는지(측정 시각)"],
      [/Access/, "옛 배포의 공개 접근을 무엇으로 막았는지(Cloudflare Access)"],
    ]) if (!re.test(ops)) bad(`HANDOFF 운영현황 블록에 ${what} 가 없다`);
    if (handoffT.indexOf(OPS0) !== handoffT.lastIndexOf(OPS0))
      bad("docs/HANDOFF.md 에 운영현황 블록이 둘 이상이다 — 현재 운영 상태의 원본은 하나여야 한다");
  }
}

// ── 19-e. 「Access 로 막았다」를 「404 가 됐다 / 삭제됐다」로 승격하지 않았나 ──────
// 2026-08-23 의 실측은 **302 → Access** 이지 404 가 아니다. 그 둘을 같게 적으면
// 복원 금지 해제 조건 ⑦ 이 저절로 충족된 것처럼 읽힌다 — 그건 별도 검토 대상이다.
{
  const HIST_ONLY2 = /당시 사실|역사 기록/;
  for (const f of DOCS) {
    R(f).split("\n").forEach((ln, i) => {
      if (HIST_ONLY2.test(ln) || /^\s*\|(\s*[^|]{0,16}\|)?\s*~~/.test(ln)) return;
      const said = ln.replace(/「[^」]*」/g, "");
      const m = /옛[^\n]{0,14}배포[^\n]{0,40}(404\s*(가|로)?\s*(됐|된|바뀌)|사라졌|없어졌)/.exec(said);
      if (!m) return;
      const near = said.slice(Math.max(0, m.index - 24), m.index + m[0].length + 24);
      if (/아니|않|못|은 아직|미충족/.test(near)) return;
      bad(`${f}:${i + 1} 옛 배포가 404 가 됐다고 말한다 — 실측은 302 → Access 다(배포는 남아 있다)\n      "${ln.trim().slice(0, 100)}"`);
    });
  }
  // 반대 방향 — 조건 ⑦ 이 Access 하나로 충족됐다고 적으면 안 된다.
  for (const f of DOCS) {
    R(f).split("\n").forEach((ln, i) => {
      if (HIST_ONLY2.test(ln)) return;
      // ⚠️ **인용(「…」)은 주장이 아니다.** 금지 표현을 **나열하는** 문장이 실제로 있다
      //    (「옛 배포 폐쇄 완료」·「복원 금지 조건 ⑦ 충족」을 쓰지 않는다고 적은 줄).
      const claim = ln.replace(/「[^」]*」/g, "");
      // 「⑦ 충족과도 **다르다**」처럼 **구별하는** 문장은 주장이 아니다 — 오히려 규칙을 적는 쪽이다.
      if (/조건 ⑦[^\n]{0,30}(충족|닫혔)/.test(claim) && !/미충족|아니|별도|않|다르다|같지 않/.test(claim))
        bad(`${f}:${i + 1} 복원 금지 해제 조건 ⑦ 이 충족됐다고 말한다 — Access 차단은 D1~D12 증명이 아니다`);
    });
  }
}
ok("운영현황 — 낡은 서술 0건 · 제어면 삭제 ≠ 공개 접근 차단 ≠ 404 · 조건 ⑦ 과장 0건");

// ── 20. **날짜가 붙은 운영 기록 절** 중 옛 것이 현재형 판정을 계속 주장하지 않나 ──────
//
// 재현(2026-08-23): `docs/HANDOFF.md` 의 `## 2026-08-22 (2) 운영 반영 기록` 절이
// 「그러므로 **지금 사실**은 공개 URL 폐쇄 ❌ 미완료」·「**다음 단계는** Cloudflare 지원 문의가
// 필요하다」를 그대로 들고 있었다. 그런데 문서 맨 앞에는 **더 최신인 2026-08-23 Access 기록**이
// 있고 거기서는 15개가 302 로 막혔다. 두 절이 서로 다른 「지금」을 말한 것이다.
//
// **왜 기존 검사가 못 잡았나**: 검사 19-b 는 「제목이 지금·현재라고 말하는 절」과 마커 블록만
// 본다. `## 2026-08-22 (2) 운영 반영 기록 …` 이라는 제목에는 그 말이 없어서 범위 밖이었다.
// 게다가 검사 17·18 은 그때 **「삭제한 주소가 아직 답한다」는 문장이 있을 것을 요구**하고
// 있었으므로, 낡은 현재형 문장이 오히려 통과 조건을 채워 주고 있었다.
//
// 고친 방법: **날짜 제목 자체를 순서로 쓴다.** 같은 문서 안에서 `## <YYYY-MM-DD> … 운영 반영 기록`
// 을 모두 모아 가장 최신 날짜를 찾고, **그보다 오래된 절**에서는 현재형 운영 판정을 금지한다.
// 면제는 그 절이 스스로 「당시」라고 밝힌 경우뿐이다.
{
  const DATED = /^##\s+(\d{4})-(\d{2})-(\d{2})[^\n]*운영 반영 기록/;
  for (const f of DOCS) {
    const lines = R(f).split("\n");
    const secs = [];
    lines.forEach((ln, i) => {
      const m = DATED.exec(ln);
      if (m) secs.push({ date: `${m[1]}-${m[2]}-${m[3]}`, start: i, title: ln.trim() });
    });
    if (secs.length < 2) continue;                       // 비교할 것이 없으면 대상이 아니다
    secs.forEach((s, k) => { s.end = k + 1 < secs.length ? secs[k + 1].start : lines.length; });
    const newest = secs.reduce((a, b) => (a.date >= b.date ? a : b)).date;

    // 현재형 **운영 판정**만 잡는다. 절차 설명·명령어·과거 서술은 대상이 아니다.
    const PRESENT_VERDICT = [
      [/그러므로\s*지금 사실은|지금 사실은\s*\*\*/, "「지금 사실은 …」"],
      [/다음 단계는[^\n]{0,40}(필요하다|이다)/, "「다음 단계는 … 필요하다」"],
      [/현재 (상태|판정)은[^\n]{0,30}(이다|다)\b/, "「현재 상태는 …」"],
    ];
    for (const s of secs) {
      if (s.date === newest) continue;                   // 가장 최신 절은 현재형이어도 된다
      for (let i = s.start; i < s.end; i++) {
        const ln = lines[i];
        // 그 줄이나 절 제목이 스스로 「당시」라고 밝히면 면제다.
        if (/당시|그날|역사 기록|그때의 기록/.test(ln)) continue;
        for (const [re, what] of PRESENT_VERDICT) {
          if (!re.test(ln)) continue;
          bad(`${f}:${i + 1} ${s.date} 절이 ${what} 라는 **현재형 운영 판정**을 한다 — `
            + `이 문서에는 더 최신인 ${newest} 운영 기록이 있다. 옛 절은 「당시 판정」으로 적고 `
            + `현재 상태는 최신 절로 넘긴다\n      "${ln.trim().slice(0, 90)}"`);
        }
      }
    }
    // 반대 방향 — 옛 절이 「당시」라고 밝히는 문장을 통째로 지워도 안 된다(왜 그렇게 판단했는지가 사라진다).
    const oldest = secs.reduce((a, b) => (a.date <= b.date ? a : b));
    if (!lines.slice(oldest.start, oldest.end).some((ln) => /당시|그날|역사 기록|그때의 기록/.test(ln)))
      bad(`${f} 의 ${oldest.date} 운영 기록 절에 「당시」 표식이 하나도 없다 — 옛 절이 현재로 읽힌다`);
  }
}
ok("날짜별 운영 기록 — 옛 절의 현재형 판정 0건 · 당시 표식 보존");

// ── 21. 움직이는 커밋 해시를 현재 상태 표에 **고정**하지 않았나 ──────────────
//
// 재현(2026-08-23): 운영현황의 「미배포 로컬 커밋」 행이 `156fd8a`·`41455b6`·`8628e14` 를
// **「최신 세 커밋」**이라고 적고 있었다. 그 뒤로 커밋이 셋 더 쌓여서 이미 낡았는데
// 어떤 검사도 보지 않았다.
//
// ⚠️ **특정 해시 하나를 금지하지 않는다.** 그러면 다음 해시로 바꿔 적는 순간 또 통과한다.
//    금지하는 것은 **「최신/최근 커밋」이라는 말과 커밋 해시가 같은 줄에 있는 것** 자체다.
//    배포된 지점(`7477867` 같은 **고정된 운영 사실**)은 그 말과 붙지 않으므로 통과한다.
// ⚠️ **Git 을 조회하지 않는다.** 메타데이터 없는 archive 에서도 돌아야 하므로,
//    「문서에 움직이는 해시를 적지 않는다」는 **문서 내부 불변식**으로만 만든다.
{
  const OPS0 = "<!-- 현재상태:시작 -->", OPS1 = "<!-- 현재상태:끝 -->";
  const OPSA = "<!-- 운영현황:시작 -->", OPSB = "<!-- 운영현황:끝 -->";
  const MOVING = /(최신|최근|현재)\s*(\S{0,4}\s*)?커밋/;
  const HASH = /`[0-9a-f]{7,40}`/;
  for (const f of DOCS) {
    const txt = R(f);
    for (const [a, b] of [[OPS0, OPS1], [OPSA, OPSB]]) {
      const i = txt.indexOf(a), j = txt.indexOf(b, i + 1);
      if (i < 0 || j < 0) continue;
      txt.slice(i, j).split("\n").forEach((ln) => {
        if (/당시 사실|역사 기록/.test(ln)) return;
        // ⚠️ **근접해야 잡는다.** 「최신 로컬 커밋은 배포하지 않았다 … 라이브는 `<배포ID>` 다」처럼
        //    같은 줄 멀리에 **배포 지점**이 적힌 것은 고정이 아니다(실측 오탐 1건).
        //    잡으려는 것은 해시가 **그 말의 대상으로 바로 제시된** 모양이다 — 「최신 세 커밋(`abc1234`…)」.
        const mv = MOVING.exec(ln);
        if (!mv) return;
        const near = ln.slice(mv.index, mv.index + mv[0].length + 30);
        // 「…를 **적지 않는다**」류의 규칙 문장은 주장이 아니다. ⚠️ **부정은 그 말 바로 옆에
        //    있어야 면제다** — 줄 전체에서 찾으면 같은 줄 다른 문장의 부정이 진짜 회귀를 덮는다
        //    (돌연변이 D13 이 정확히 그렇게 살아남았다: 첫 문장만 고쳐도 뒤의 규칙 문장이 면제시켰다).
        if (/적지 않는다|고정하지 않|쓰지 않는다|묻는다/.test(near)) return;
        if (HASH.test(near))
          bad(`${f} 현재 상태 표가 움직이는 커밋 해시를 「${mv[0]}」으로 고정했다 — `
            + `HEAD 는 커밋마다 움직이므로 손으로 유지하면 반드시 낡는다. `
            + `고정된 운영 사실(배포된 source)만 적고 현재 HEAD 는 git 에게 묻는다\n      "${ln.trim().slice(0, 90)}"`);
      });
    }
  }
}
ok("현재 상태 표 — 움직이는 커밋 해시 고정 0건");

// ── 25. **Access 기록이 있으면 현재 상태가 「아직 401」이라고 말할 수 없다** (2026-08-23) ──
//
// ⛔ **왜 이 검사가 필요했나 — 검사 방법의 공백이다.** 위 검사 ③ 은 「삭제한 주소가 아직
//    응답 중」이라는 문장이 **어디엔가 하나 있으면**(`stillUp`) 통과시켰고, 그 갈래에
//    `공개 URL 폐쇄[^\n]{0,10}(미완료|❌)` 를 **허용 형태로 넣어 뒀다.** 그래서 2026-08-23 에
//    프리뷰 액세스로 15개를 전부 302 로 막은 뒤에도 `docs/OPS_RUNBOOK.md` §0 과
//    `docs/SECURITY_RELEASE_CHECKLIST.md` 하단이 **「아직 401 이다 · 공개 URL 폐쇄 미완료」**를
//    현재형으로 말했고, `npm test` 는 통과했다 — 그 낡은 문장이 오히려 검사를 **만족시키고**
//    있었다. 검사가 「둘 중 하나」를 받는 한, 낡은 쪽이 정답 자리를 차지한다.
//
// 그래서 **최신 사실을 기준으로 갈라 잰다**: Access 기록이 있으면 허용 형태는
// **「404 가 아니다」 하나뿐**이고, 「아직 401」·「폐쇄 현재 미완료」는 **현재 상태 구간에서
// 금지**된다. ⚠️ **역사 기록은 건드리지 않는다** — 「당시 사실」·「역사 기록」·⛔ 표식이 붙은
// 줄과 현재 상태 구간 밖은 그대로 통과한다(옛 401 실측은 반드시 보존돼야 한다).
{
  const all = DOCS.map((f) => [f, R(f)]);
  // Access 가 실제로 적용됐다는 기록. 세 조각이 다 있어야 한다 — 「하려고 한다」와 구분한다.
  const accessApplied = all.some(([, t]) =>
    /프리뷰 액세스|Preview Access/.test(t) && /cloudflareaccess\.com/.test(t) && /302/.test(t));

  if (accessApplied) {
    // ① 현재 상태 구간에서 「지금도 401」·「폐쇄가 지금 미완료」라고 말하지 않는다.
    //    같은 뜻의 다른 문장도 잡도록 **의미 단위**로 적는다(한 문장 하드코딩이 아니다).
    const STALE = [
      [/공개 URL[^\n]{0,12}폐쇄[^\n]{0,12}(미완료|❌|아직|안 됐|되지 않)/, "「공개 URL 폐쇄가 지금 미완료」"],
      [/폐쇄[^\n]{0,10}(미완료|❌)/, "「폐쇄 미완료」"],
      [/(옛|지운|삭제한)[^\n]{0,20}(배포|주소|해시)[^\n]{0,30}(아직|여전히|계속)[^\n]{0,20}401/, "「옛 배포가 아직 401」"],
      [/(아직|여전히|계속)[^\n]{0,16}401[^\n]{0,16}(로 )?(답한다|응답한다|남아 있다)/, "「아직 401 로 답한다」"],
    ];
    for (const [f, t] of all) {
      const i = t.indexOf(NOW0), j = t.indexOf(NOW1);
      const now = i >= 0 && j > i ? t.slice(i, j) : null;
      if (!now) continue;
      now.split("\n").forEach((ln, k) => {
        if (HIST.test(ln) || HISTORY_MARK.test(ln)) return;   // 역사 서술은 면제
        for (const [re, what] of STALE) {
          if (!re.test(ln)) continue;
          bad(`${f} 현재 상태가 ${what} 이라고 말한다 — 2026-08-23 프리뷰 액세스로 `
            + `옛 15개는 전부 302(Access) 다. 옛 401 실측은 「당시 사실」로 남기고 `
            + `현재형 판정만 고친다\n      "${ln.trim().slice(0, 90)}"`);
          break;
        }
      });
    }
    // ② 그렇다고 **404·삭제로 승격해서도 안 된다.** 허용 형태가 실제로 있어야 한다.
    if (!all.some(([, t]) => /404\s*(가|는)?\s*아니/.test(t)))
      bad("Access 로 막았다는 기록은 있는데 「404 가 아니다」가 어디에도 없다 — 「막았다 = 사라졌다」로 읽힌다");
    if (!all.some(([, t]) => /가역적|끄면[^\n]{0,20}401/.test(t)))
      bad("Access 차단이 **가역적**이라는 사실이 어디에도 없다 — 끄면 그 자리에서 다시 401 이다");
    // ③ **옛 401 실측은 지워지면 안 된다.** 「당시」 표식과 함께 남아 있어야 한다.
    const kept = all.some(([, t]) => t.split("\n").some((ln) =>
      HISTORY_MARK.test(ln) && /401/.test(ln)));
    if (!kept)
      bad("2026-08-22 의 401 실측이 「당시」 표식과 함께 남아 있지 않다 — 기록은 고치는 것이 아니라 시점을 붙이는 것이다");
  }
}
ok("Access 기록 이후 — 현재형 「아직 401」 0건 · 404 승격 0건 · 옛 401 실측 보존");

// ── 26. **돌연변이 개수는 `MUTATIONS` 에서 파생한다** (2026-08-23) ──────────
//
// ⛔ 재현: `CLAUDE.md` 와 체크리스트가 「22종 · 사망 22」라고 적고 있었는데 실제 목록은
//    **35종(동작 22 · 정적 13)** 이었다. 「22종」이 전체인지 동작 검사만인지 문장만으로는
//    알 수 없었고, 어느 검사도 그 숫자를 목록과 대조하지 않았다.
// 그래서 **손으로 적은 총수를 금지하지 않되, 적었으면 목록과 같아야 한다.**
// ⚠️ 동작 검사만 말할 때는 반드시 **「동작」이라고 명시**해야 한다 — 정적 검사가 아무리
//    촘촘해도 런타임 방어를 증명하지 못한다(그 착각이 이 저장소가 겪은 사고의 모양이다).
{
  const { MUTATIONS } = await import("./mutations.mjs");
  const total = MUTATIONS.length;
  const behave = MUTATIONS.filter((m) => (m.kind || "동작") === "동작").length;
  const statik = total - behave;
  const counts = { total, behave, statik };
  // ── 사각지대 둘을 2026-08-24 에 닫았다(둘 다 「정적 17」 하나를 놓치고 있었다) ──
  //
  // ① **「종」이 붙은 표기만 셌다.** 문형이 `(\d+)\s*종` 으로 끝나서 괄호형 하위 분류
  //    `(동작 26 · 정적 17)` 은 **하나도 안 걸렸다.** 총계는 「46종」이라 통과하고,
  //    그 옆의 내역만 낡아 **46 ≠ 26+17** 이라는 산술 모순이 문서에 남았다.
  // ② **문맥 gate 를 같은 줄에서만 봤다.** 그 내역은 줄바꿈 뒤 다음 줄 머리에 있어서
  //    「돌연변이」라는 단어가 **앞줄**에 있었다 — 「종」을 붙였더라도 gate 에서 걸러졌다.
  //
  // 그래서 ① 하위 분류는 「종」을 선택으로 두고 ② 문맥은 **앞 2줄까지** 본다.
  // 범위는 그대로 좁다 — 돌연변이 문맥 밖의 「정적 17」은 여전히 안 센다.
  const CTX = /돌연변이|mutate\.mjs|mutations\.mjs/;
  for (const [f, t] of DOCS.map((f) => [f, R(f)])) {
    const lines = t.split("\n");
    lines.forEach((ln, i) => {
      if (!lines.slice(Math.max(0, i - 2), i + 1).some((l) => CTX.test(l))) return;
      // ⚠️ **「N종」을 아무 데서나 세지 않는다.** 같은 줄의 「잔여 위험 6종」이나 옛 보고서를
      //    인용한 「34종 중 33종 사망」까지 잡으면 검사가 못 쓰게 된다(실측 오탐 9건).
      //    **현재값을 주장하는 정해진 문형에서만** 센다 — 그래서 문서는 이 형태로 적어야 한다.
      for (const m of ln.matchAll(
        /(?:목록\s*|현재\s*|총\s*|합계\s*)(\d+)\s*종|(동작|정적)\s*(?:검사\s*)?(\d+)\s*종?/g)) {
        // ⚠️ **면제도 주장 바로 옆(±80자)에서만 본다**(검사 19-c·27·31 과 같은 무늬다).
        //    줄 전체에 걸면 머리의 「당시」 한 단어가 꼬리의 현재 수치까지 면제시킨다.
        //    ⛔ `HIST` 는 쓰지 않는다 — 거기엔 ⛔ 가 들어 있어서 경고 기호가 붙은 줄이면
        //    무엇이든 면제됐고, 체크리스트 23번이 그 한 글자로 빠져나가 D15 가 살아남았다.
        const near = ln.slice(Math.max(0, m.index - 80), m.index + 80);
        if (HISTORY_MARK.test(near)) continue;
        const n = +(m[1] ?? m[3]);
        const kind = m[1] ? "total" : (m[2] === "동작" ? "behave" : "statik");
        if (n !== counts[kind])
          bad(`${f}:${i + 1} 돌연변이 개수를 「${m[0].trim()}」이라고 적었다 — `
            + `scripts/mutations.mjs 의 실제는 총 ${total}종(동작 ${behave} · 정적 ${statik}) 이다\n`
            + `      "${ln.trim().slice(0, 90)}"`);
      }
    });
  }
}
ok("돌연변이 개수 — 문서의 주장이 MUTATIONS 목록과 일치");

// ── 27. **미배포 범위를 말하는 줄의 위협 범위는 최신까지여야 한다** (2026-08-23 신설) ──
//
// 재현: 위협 64 를 닫은 뒤에도 세 곳이 「위협 57~63 의 수정은 로컬에만 있다」로 남아 있었다
// (`CLAUDE.md` 는 57~60 이었다). 검사 4 는 **선언된 개수**(「위협 65건」)만 보고, 검사 19-b·25 는
// 이 문장들을 현재 상태 구간 밖에서 만난다 — 그래서 셋 다 통과했다.
//
// **왜 이 규칙이 파생 가능한가**: 「그 뒤 로컬 커밋은 전부 미배포다」는 **끝이 열린 주장**이다.
// 배포된 source 이후에 닫은 위협은 전부 미배포이므로, 그 범위의 끝은 **언제나 최신 위협 번호**여야
// 한다. 그러니 숫자를 하드코딩하지 않고 위협 표에서 뽑은 `maxTh` 와 대조한다.
//
// ⚠️ **일부러 좁다.** 「미배포·로컬에만」을 말하는 줄에서만 본다 — 특정 감사 회차를 가리키는
//    범위(「위협 43~47 을 닫았다」)는 그 회차의 사실이라 바뀌면 안 된다.
{
  // ⛔ **옛 검사가 거짓을 강제하고 있었다**(2026-08-25 정정). 그것은 「배포된 source」를 말하는
  //    줄과 「미배포」를 말하는 줄을 **같은 주장**으로 묶고, 둘 다 범위 끝이 **최신 위협 번호**
  //    여야 한다고 요구했다. 그래서 세 문서가 `e02e810` 에 위협 57~69 가 들어 있다고 적었고,
  //    **66~69 는 그 커밋에 없다.** 검사를 통과하려면 거짓을 적어야 했다.
  //
  // 두 축은 **다른 사실**이므로 따로 잰다:
  //   배포됨   → 끝번호는 **배포 시점**의 최대 위협 번호여야 한다
  //   미배포   → 시작은 배포 시점 +1, 끝은 **지금**의 최대 위협 번호여야 한다
  //
  // ⚠️ 두 숫자 다 **손으로 적지 않는다.** 배포 시점 값은 `git show <SOURCE>:설계서` 를 파싱해
  //    얻는다(`scripts/deployed.mjs`) — 그 파일이 드는 것은 **source 해시 하나**뿐이다.
  const { maxThreat: depTh } = deployedRanges();

  if (!deployedIsAncestorOfHead())
    bad(`배포 지점 ${DEPLOYED_SOURCE} 이 HEAD 의 조상이 아니다 — 배포 경계 주장 전체가 뜻을 잃는다`);
  // ⚠️ **「로컬 커밋이 있다」만으로는 모순이 아니다**(2026-09-02 정정). 옛 판정에는 적히지 않은
  //    전제가 있었다 — 「배포 뒤 로컬 커밋은 언제나 위협을 더한다」. **배포 기록 커밋**은
  //    위협을 하나도 안 더하므로, 그 전제가 깨지는 순간 문서화된 배포 절차(배포 → 경계 갱신
  //    커밋)를 **끝낼 수 없었다.** ⛔ 잡으려던 것은 그대로 잡힌다 — 「표가 바뀌었는데 최대
  //    번호가 안 늘었다」가 정확히 그 결함이고, 판정은 `boundaryStale()` 한 자리가 소유한다.
  const threatsChanged = threatTableChangedSinceDeploy();
  if (boundaryStale(depTh, maxTh, commitsSinceDeploy().length > 0, threatsChanged))
    bad(`배포 시점 위협 최대(${depTh})가 지금(${maxTh}) 이상인데 위협 표가 배포 뒤에 바뀌었다 — `
      + "번호를 안 올렸거나 경계가 낡았다");
  // 자기검사 — git 에 기대는 검사는 변이를 먹여도 「아무것도 실패하지 않음」으로 통과할 수 있다.
  for (const [args, want, why] of [
    [[94, 94, true, true], true, "표가 바뀌고 번호가 그대로인데 안 걸렸다"],
    [[94, 94, true, false], false, "위협을 안 더한 커밋(배포 기록)이 걸렸다"],
    [[94, 94, false, true], false, "로컬 커밋이 없는데 걸렸다"],
    [[94, 95, true, true], false, "번호가 늘었는데 걸렸다"],
  ]) if (boundaryStale(...args) !== want) bad(`배포 경계 정합성 self-test: ${why} (${args})`);
  // 표 비교의 순수 부분도 합성 입력으로 잰다. ⛔ 이것이 없으면 「행을 하나도 안 뽑는다」는
  // 변이가 **지금처럼 표가 같은 시점에** 동등 변이가 되어 조용히 살아남는다.
  {
    const A = "| **93** | 가 |\n| **94** | 나 |", B = "| **93** | 가 |\n| **94** | 다 |";
    const C = A + "\n| **95** | 라 |";
    if (!threatRows(A)) bad("배포 경계 self-test: 위협 표에서 행을 하나도 못 뽑는다");
    if (threatRows(A) === threatRows(B)) bad("배포 경계 self-test: 같은 번호에 다른 내용을 같다고 읽는다");
    if (threatRows(A) === threatRows(C)) bad("배포 경계 self-test: 행이 하나 늘었는데 같다고 읽는다");
    if (threatRows(A) !== threatRows(A + "\n본문 문장은 행이 아니다"))
      bad("배포 경계 self-test: 표 행이 아닌 문장을 행으로 읽는다");
  }

  // 한 줄이 어느 축의 주장인지. **미배포 표현이 있으면 미배포 쪽으로 읽는다** — 「배포됐다.
  // 그 뒤는 미배포다」처럼 한 줄이 둘 다 담으면 더 좁은(닫는) 쪽으로 판정한다.
  const DEPLOYED = /배포된 source|여기 들어 있다|수정이 배포됐다/;
  const UNRELEASED = /미배포|로컬에만|배포하지 않았다|배포되지 않았다|로컬 커밋/;
  // ⚠️ **먼저 나오는 판정어를 따른다.** 뒤따르는 90자 안에 두 축이 다 있을 수 있다
  //    (「…의 수정이 여기 들어 있다. 그 뒤는 로컬 커밋뿐이다」) — 그때 이 범위를 설명하는 것은
  //    **가장 가까운** 쪽이다. 고정 우선순위를 두면 그 줄이 통째로 오판된다(실제로 그랬다).
  const verdictFor = (after, lo, hi) => {
    const d = after.search(DEPLOYED), u = after.search(UNRELEASED);
    const isUnreleased = u >= 0 && (d < 0 || u < d);
    if (isUnreleased) {
      if (lo !== depTh + 1 || hi !== maxTh)
        return `미배포 주장의 범위는 ${depTh + 1}~${maxTh} 여야 한다`;
    } else if (d >= 0) {
      if (hi !== depTh)
        return `배포 주장의 끝번호는 배포 시점의 ${depTh} 여야 한다`;
    }
    return null;
  };

  // ⚠️ **줄 단위로 보지 않는다.** 한 줄이 두 축을 함께 담을 수 있고(「…배포됐다. 그 뒤는
  //    배포되지 않았다」), 반대로 한 문장이 **줄을 걸칠 수도** 있다(runbook 이 그렇다).
  //    그래서 문서 전체에서 찾고, 판정은 **범위 바로 뒤에 오는 말**에 귀속시킨다 —
  //    한국어에서 판정어("…의 수정이 배포됐다" · "…는 배포하지 않았다")가 범위 뒤에 온다.
  for (const f of DOCS) {
    const text = R(f);
    for (const m of text.matchAll(/위협\s*\*{0,2}(\d+)~(\d+)\*{0,2}/g)) {
      const after = text.slice(m.index, m.index + 90).replace(/\s+/g, " ");
      if (!DEPLOYED.test(after) && !UNRELEASED.test(after)) continue;   // 판정 불가는 건너뛴다
      // ⚠️ **면제는 주장 바로 옆에서만 본다**(2026-08-24). 줄 전체에서 찾았더니, 머리에
      //    현재형 판정을 담고 꼬리에 「당시 …」를 단 긴 표 행이 통째로 빠져나갔다.
      const near = text.slice(Math.max(0, m.index - 70), m.index + 70);
      if (HISTORY_MARK.test(near)) continue;
      const why = verdictFor(after, +m[1], +m[2]);
      if (why) {
        const line = text.slice(0, m.index).split("\n").length;
        bad(`${f}:${line} 배포 경계 범위를 「${m[0].trim()}」이라고 적었다 — ${why}\n`
          + `      "${after.slice(0, 90)}"`);
      }
    }
  }

  // ── **독립 self-test.** 이 검사 하나에 기대지 않는다 (2026-08-25 · §5) ──
  // 위 판정을 무력화하는 변이가 「아무 줄도 안 걸리니 통과」로 조용히 살아남으면 안 된다.
  // 그래서 **합성 입력**을 직접 먹여 본다 — 실제 문서와 무관하게, 판정이 살아 있는지만 잰다.
  {
    const cases = [
      // ⚠️ **배포 지점이 HEAD 면 이 갈래는 퇴화한다**(2026-09-02 · depTh === maxTh).
      //    「최신 끝번호」와 「배포 시점 끝번호」가 같은 값이라 **구별할 대상이 없다** —
      //    그때 이 입력은 틀린 주장이 아니라 **올바른 주장**이고, 안 걸리는 것이 맞다.
      //    ⛔ 그래서 검사를 무르게 하지 않고 **합성 입력만** 조건부로 둔다. 아래 「하나 넘긴다」는
      //    두 값이 같든 다르든 언제나 틀린 주장이므로 **무조건** 돌아 커버리지가 안 줄어든다.
      ...(depTh === maxTh ? [] : [
        ["배포된 source 는 X 다. 위협 57~" + maxTh + " 의 수정이 여기 들어 있다", true,
         "배포 주장에 최신 끝번호를 적었는데 안 걸렸다"]]),
      ["배포된 source 는 X 다. 위협 57~" + (maxTh + 1) + " 의 수정이 여기 들어 있다", true,
       "배포 주장이 최대 번호를 하나 넘겼는데 안 걸렸다"],
      ["배포된 source 는 X 다. 위협 57~" + depTh + " 의 수정이 여기 들어 있다", false,
       "올바른 배포 주장이 걸렸다"],
      ["위협 " + (depTh + 1) + "~" + maxTh + " 는 배포하지 않았다", false,
       "올바른 미배포 주장이 걸렸다"],
      ["위협 57~" + maxTh + " 는 배포하지 않았다", true,
       "미배포 주장이 배포된 번호까지 끌어안았는데 안 걸렸다"],
    ];
    for (const [line, shouldFail, why] of cases) {
      const m = [...line.matchAll(/위협\s*(\d+)~(\d+)/g)][0];
      const got = !!verdictFor(line, +m[1], +m[2]);
      if (got !== shouldFail) bad(`배포 경계 self-test: ${why} (입력: "${line}")`);
    }
  }
}
ok(`배포 경계 — 배포 주장은 ${deployedRanges().maxThreat} · 미배포 주장은 ${deployedRanges().maxThreat + 1}~${maxTh} (self-test 4건 포함)`);

// ── 28. **매핑 절의 「N건 전부 연결됐다」는 실제 최대 T 번호와 같아야 한다** (2026-08-24 신설) ──
//
// 재현: §13-6 이 T81 까지 행을 갖고 있는데 바로 아래 요약이 「**79건** 전부 실행 가능한 단언으로
// 연결됐다」로 남아 있었다. T80·T81 을 더하면서 표만 늘리고 합계 문장을 안 고쳤다.
//
// **왜 검사 4 가 놓쳤나**: 저기는 `테스트\s*(?:명세\s*)?(\d+)\s*건` 을 찾는다. 이 문장은
// 「79건」으로 **바로 시작**해서 그 문형에 안 걸린다. 개수를 말하는 방식이 하나 더 있었던 것이다.
//
// ⚠️ **숫자를 여기 적지 않는다.** 기준은 문서에서 뽑은 `maxT` 다 — 그래야 T 를 더하는 사람이
//    이 검사를 따로 기억하지 않아도 된다. 범위도 **매핑 절 안**으로 좁힌다(다른 절의 「N건」은
//    회차별 결함 수처럼 다른 것을 센다).
{
  const mapStart = s3.indexOf("### 13-6.");
  if (mapStart < 0) bad(`${STAGE3} §13-6 매핑 절을 못 찾았다 — 검사기가 낡았다`);
  else {
    const rest = s3.slice(mapStart + 1);
    const nextHead = rest.search(/\n#{2,3} /);
    const sec = nextHead < 0 ? rest : rest.slice(0, nextHead);
    const claims = [...sec.matchAll(/(\d+)\s*건\s*전부[^\n]*?연결/g)];
    if (!claims.length)
      bad(`${STAGE3} §13-6 에 「N건 전부 … 연결」 요약이 없다 — 문장을 지웠거나 검사기가 낡았다`);
    for (const m of claims) {
      if (+m[1] !== maxT)
        bad(`${STAGE3} §13-6 이 「${m[0].trim()}」이라고 적었다 — 매핑 표의 최대는 T${maxT} 다`);
    }
  }
}
ok(`§13-6 매핑 합계 == T${maxT}`);

// ── 29. **현재 상태 블록의 배포 ID·source 는 「현재 라이브」와 같아야 한다** (2026-08-24 신설) ──
//
// 재현: 2026-08-24 에 production 이 `7362d2f0`(source `e02e810`)로 바뀐 뒤에도 현재 상태
// 블록 **네 곳**이 안전 동기화를 여전히 `19e69dee`(source `7477867`)라고 적고 있었다 —
// 체크리스트 5번·14번, `docs/HANDOFF.md` 단계 현황 4단계 행, 설계서 §현재 상태.
//
// **왜 기존 검사가 못 잡았나**: 검사 7 의 `STALE_NOW`·`NOW_MUST` 는 **문구**만 보고 배포 ID 는
// 안 봤다. 검사 21(운영현황)은 `docs/HANDOFF.md` §2 만 봤고, 다른 문서의 현재 상태 블록은
// 아무도 배포 ID 로 대조하지 않았다. 날짜가 옆에 있으면 사람 눈에도 「그때 기록」처럼 보인다.
//
// **면제는 날짜가 아니라 말로 받는다.** 「2026-08-22 완료」 같은 날짜는 옛 배포를 현재 사실처럼
// 적어도 붙는다 — 실제로 그렇게 통과했다. 그래서 **당시·직전·롤백·옛·역사** 중 하나가
// 주장 바로 옆(±80자)에 있어야 옛 배포 ID 를 허용한다.
{
  // ⚠️ **「옛」 한 글자를 면제 표식으로 쓰지 않는다**(2026-08-24 · 첫 시도의 실수).
  //    「옛 배포 **15개 삭제**」가 옆줄에 흔해서, 그 한 단어가 낡은 배포 ID 를 통째로
  //    빠져나가게 했다 — `docs/HANDOFF.md` 단계 현황과 설계서 §현재 상태가 그렇게 통과했다.
  const PAST = /당시|직전|롤백|역사|그날|옛 (?:위험 )?세대/;
  const live = new Set([LIVE.deploy, LIVE.source, LIVE.preview].filter(Boolean));
  for (const f of [...NOW_FILES, "docs/OPS_RUNBOOK.md"]) {
    const t = R(f);
    const i = t.indexOf(NOW0), j = t.indexOf(NOW1);
    if (i < 0 || j < i) continue;            // 블록 부재는 검사 7 이 이미 말한다
    const now = t.slice(i, j);
    const line0 = t.slice(0, i).split("\n").length;
    for (const m of now.matchAll(/`([0-9a-f]{7,8})`/g)) {
      if (live.has(m[1])) continue;
      const near = now.slice(Math.max(0, m.index - 80), m.index + 80);
      if (PAST.test(near)) continue;
      bad(`${f}:~${line0 + now.slice(0, m.index).split("\n").length - 1} 현재 상태 블록이 `
        + `배포·source \`${m[1]}\` 를 현재 사실처럼 적었다 — 지금 라이브는 `
        + `${LIVE.deploy}(source ${LIVE.source})다. 옛 배포는 **당시·직전·롤백** 맥락에서만 적는다\n`
        + `      "…${near.replace(/\n/g, " ").trim().slice(0, 110)}…"`);
    }
  }
}
ok(`현재 상태 블록의 배포 ID == 현재 라이브 ${LIVE.deploy}`);

// ── 30. **「로컬 완료 · 배포 안 함」은 배포 뒤에 거짓이다** (2026-08-24 신설) ──
//
// 재현: 위협 57~60 을 고친 네 행이 배포 뒤에도 「**로컬 완료 2026-08-22 · 배포 안 함**」을
// 현재형으로 달고 있었다. 그 수정은 `${LIVE.source}` 에 들어가 production 으로 나갔다.
//
// **왜 검사 27 이 못 잡았나**: 저기는 「위협 N~M」이라는 **범위**를 말하는 줄만 본다.
// 이 네 행은 각자 위협 하나(57·58·59·60)만 가리켜 범위 문형에 안 걸렸다.
//
// **왜 파생 가능한가**: 배포된 source 는 저장소 역사의 한 지점이고, 문서가 「로컬 완료」라고
// 적은 수정은 전부 그 앞이다. 그러니 배포가 한 번이라도 있었다면 「로컬 완료 + 미배포」는
// **당시 기록일 때만** 참이다.
//
// ⚠️ **정리 Worker 는 예외다.** 그것은 Pages 번들이 아니라 **따로 배포하는 Worker** 라
//    Pages 배포로 나가지 않는다 — 지금도 진짜 미배포다.
{
  const LOCAL_DONE = /로컬\s*(?:구현\s*)?(?:수정\s*)?완료|로컬 구현만/;
  // ⚠️ **배포 뒤에 고친 것은 면제다**(2026-08-25). 이 검사의 원래 전제는 「문서가 「로컬
  //    완료」라고 적은 수정은 전부 배포보다 앞이다」였는데, 그 전제는 **다음 재감사가
  //    시작되는 순간 깨진다** — 배포 뒤에 새로 고친 것은 「로컬 완료 · 배포 안 함」이
  //    정확한 현재 사실이다. 그래서 **줄에 적힌 날짜**로 가른다.
  //    ⛔ 날짜가 없으면 면제하지 않는다 — 날짜를 안 적고 빠져나가는 길을 만들지 않는다.
  //
  // ⚠️ **이 술어에는 자기검사가 붙는다**(바로 아래). 검사 코드의 면제 규칙은 그 검사 자신이
  //    잡을 수 없다 — 넓히는 변이는 「아무것도 실패하지 않음」으로 조용히 통과한다.
  //    그래서 규칙을 **함수로 꺼내고 합성 입력으로 직접 잰다.**
  const exemptByDate = (ln) => !!LIVE.date
    && [...ln.matchAll(/(\d{4}-\d{2}-\d{2})/g)].some((d) => d[1] > LIVE.date);

  // 자기검사 — 배포일 전/후/무날짜 세 경우.
  {
    const before = LIVE.date.replace(/(\d{2})$/, (d) => String(+d - 1).padStart(2, "0"));
    const after = LIVE.date.replace(/(\d{2})$/, (d) => String(+d + 1).padStart(2, "0"));
    if (exemptByDate(`로컬 완료 ${before} · 배포 안 함`))
      bad(`검사 30 의 면제가 배포일(${LIVE.date}) 이전 날짜(${before})까지 면제한다 — `
        + "그러면 배포된 수정이 「미배포」를 달고 통과한다");
    if (!exemptByDate(`로컬 완료 ${after} · 배포 안 함`))
      bad(`검사 30 의 면제가 배포일 이후 날짜(${after})를 면제하지 않는다 — `
        + "배포 뒤에 새로 고친 것은 「미배포」가 참이다");
    if (exemptByDate("로컬 완료 · 배포 안 함"))
      bad("검사 30 의 면제가 날짜 없는 줄까지 면제한다 — 날짜를 안 적고 빠져나가는 길이 생긴다");
    if (exemptByDate(`로컬 완료 ${LIVE.date} · 배포 안 함`))
      bad(`검사 30 의 면제가 배포일 당일(${LIVE.date})을 면제한다 — 그날 배포된 수정이다`);
  }
  const NOT_DEPLOYED = /배포 안 함|배포하지 않음|배포하지 않았다|배포되지 않았|미배포|로컬에만/g;
  const SEPARATE = /정리\s*(?:전용\s*)?(?:Worker|크론)|cleanup/;   // 별도 배포 대상
  for (const f of DOCS) {
    R(f).split("\n").forEach((ln, i) => {
      if (!LOCAL_DONE.test(ln)) return;
      if (exemptByDate(ln)) return;
      for (const m of ln.matchAll(NOT_DEPLOYED)) {
        const near = ln.slice(Math.max(0, m.index - 80), m.index + 80);
        if (HISTORY_MARK.test(near) || SEPARATE.test(near)) continue;
        bad(`${f}:${i + 1} 「로컬 완료 … ${m[0]}」를 현재형으로 적었다 — 그 수정은 `
          + `${LIVE.source} 로 배포됐다(${LIVE.deploy}). 「당시 사실」로 적거나 배포 사실을 함께 적는다\n`
          + `      "${ln.trim().slice(0, 100)}"`);
      }
    });
  }
}
ok("「로컬 완료 · 미배포」 현재형 서술 0건");

// ── 31. **timing-safe 비교 서술은 현재 구현과 같아야 한다** (2026-08-24 신설) ──
//
// 재현: `worker/index.js` 는 요약 32바이트를 **런타임의 `crypto.subtle.timingSafeEqual()`** 로
// 비교한다(위협 62 · T79). 그런데 문서가 그 앞 단계의 결론 — 「Node 에 없으니 쓰지 않는다」 —
// 를 현재 설명처럼 남기고 있었다. 읽는 사람은 JS XOR 비교가 아직 있다고 믿는다.
//
// **기준은 코드다.** 운영 코드가 그 API 를 실제로 부르는지 여기서 읽어, 부르는 동안에는
// 「쓰지 않는다」는 문장을 금지한다. 되돌리면(다시 안 부르면) 이 검사도 저절로 꺼진다.
{
  const usesTSE = /crypto\.subtle\.timingSafeEqual\s*\(/.test(R("worker/index.js"));
  if (!usesTSE) ok("worker/index.js 가 timingSafeEqual 을 쓰지 않는다 — 서술 검사 생략");
  else {
    const NOT_USED = /쓰지 않는다|안 쓴다|사용하지 않는다|못 쓴다|쓸 수 없다|쓰지 못한다/g;
    for (const f of DOCS) {
      R(f).split("\n").forEach((ln, i) => {
        if (!/timingSafeEqual/.test(ln)) return;
        for (const m of ln.matchAll(NOT_USED)) {
          // ⚠️ **면제는 주장 바로 옆(±80자)에서만 본다**(같은 실수를 세 번째로 고쳤다 —
          //    검사 19-c · 27 과 같은 무늬다). 줄 전체에서 찾았더니, 머리에 「당시 사실」을
          //    단 긴 표 행이 꼬리의 현재형 서술까지 통째로 면제시켜 **D20 이 살아남았다.**
          //    「그때는 안 썼다」는 기록이라 남기고, **판을 밝힌 문장도 기록이다** —
          //    설계서의 위협 표는 「10판은 …라고 적었다」를 그대로 인용한다.
          const near = ln.slice(Math.max(0, m.index - 80), m.index + 80);
          if (HISTORY_MARK.test(near) || /\d+판/.test(near)) continue;
          bad(`${f}:${i + 1} timingSafeEqual 을 「${m[0]}」고 적었다 — `
            + `worker/index.js 는 digest 뒤 crypto.subtle.timingSafeEqual() 을 실제로 부른다\n`
            + `      "…${near.trim().slice(0, 110)}…"`);
        }
      });
    }
    ok("timing-safe 비교 서술 == worker/index.js 구현");
  }
}

// ── 32. **외부 전문가 상담은 「해당 없음」이다 — No-Go 사유로 되살리지 않는다** (2026-08-26 신설) ──
//
// 무엇이 문제였나: 2026-08-26 사용자 결정으로 외부 변호사·개인정보 전문가 상담이
// **필수 범위에서 제외**됐다. 그런데 「외부 법률 검토 미완료 = No-Go」는 이 저장소의 여덟 문서에
// 흩어져 있던 문장이라, **한 곳만 고치면 나머지가 다음 세션에서 그대로 되살아난다** —
// 이 저장소가 세 번 반복한 무늬가 정확히 그것이다.
//
// **역사 기록은 지우면 안 된다.** 그래서 면제는 검사 10 과 같은 좁은 방식이다 —
// **역사 표식(`당시 사실`·`역사 기록`·`⛔`)이 같은 줄이나 바로 앞 2줄에 있을 때만** 통과한다.
// 취소선(`~~…~~`)도 「지금은 아니다」의 표시라 통과시킨다.
{
  // ⚠️ **「쓰지 않는 말」 목록은 통과시킨다.** 이 저장소는 금지 표현을 **표로 열거해** 두는데,
  //    그 표를 검사가 위반으로 세면 사람이 표를 지우게 된다 — 금지 목록이 사라지는 것이
  //    금지 문구가 하나 남는 것보다 나쁘다. 두 가지로 면제한다:
  //    ① 앞뒤 2줄에 「쓰지 않는다」류 부정이 있을 때 ② 그 줄이 속한 표의 **헤더**가 「쓰지 않는 말」일 때.
  const NEGATED = /쓰지 않는|안 쓴다|사용하지 않|쓰지 못|금지|말하지 않|주장하지 않/;
  const inNoSayTable = (lines, i) => {
    if (!/^\s*\|/.test(lines[i])) return false;
    let j = i;
    while (j > 0 && /^\s*\|/.test(lines[j - 1])) j--;   // 이 표의 첫 줄(헤더)까지 거슬러 오른다
    return /쓰지 않는 말/.test(lines[j]);
  };
  const sayOk = (lines, i) =>
    NEGATED.test(lines.slice(Math.max(0, i - 2), i + 3).join(" ")) || inNoSayTable(lines, i);
  const STALE_LEGAL = [
    [/외부 법률 검토[^\n]{0,24}(미완료|대기|필요하)/, "외부 전문가 상담은 해당 없음이다(필수 범위 제외)"],
    [/외부 법률 검토가[^\n]{0,20}(공개 )?출시 조건/, "출시 조건에서 빠졌다"],
    [/(변호사|전문가)[^\n]{0,16}회신[^\n]{0,10}대기/, "회신을 기다리는 상태가 아니다"],
    [/L1~L16[^\n]{0,30}(답변 전|회신)[^\n]{0,10}(출시 금지|대기)/, "L1~L16 은 세 상태로 분류됐다"],
    [/법률 검토 결과에 종속/, "결정 3·4 는 2026-08-18 에 확정됐다"],
    [/외부 전문가에게 전달한 뒤 결정/, "자체 검토로 결정했다"],
    [/(변호사|외부 전문가)[^\n]{0,30}않았으므로[^\n]{0,10}No-Go/, "상담 미실시는 No-Go 사유가 아니다"],
    [/No-Go[^\n]{0,40}외부 법률 검토/, "No-Go 사유에 외부 상담을 넣지 않는다"],
    [/외부 법률 검토[^\n]{0,40}No-Go/, "같음"],
  ];
  // ⚠️ 검사 대상은 DOCS 전부다 — 한 문서만 보면 나머지에서 되살아난다.
  for (const f of DOCS) {
    const lines = R(f).split("\n");
    for (const [re, why] of STALE_LEGAL) {
      lines.forEach((ln, i) => {
        const m = re.exec(ln);
        if (!m) return;
        if (HIST.test(ln) || struckAt(ln, m.index) || sayOk(lines, i)) return;
        if (HIST.test(lines.slice(Math.max(0, i - 2), i).join(" "))) return;
        bad(`${f}:${i + 1} 외부 전문가 상담을 현재 조건으로 말한다 — ${why}\n      "${ln.trim().slice(0, 100)}"`);
      });
    }
  }
  // 반대 방향: **거짓 주장**이 들어오면 실패한다. 상담을 안 받았다는 사실은 그대로다.
  const FALSE_CLAIM = [
    [/외부 법률 검토 완료/, "받은 적이 없다"],
    [/변호사 검토 완료/, "같음"],
    [/법적으로 완벽/, "법적 적합성을 보증하지 않는다"],
    [/법적 문제가 (전혀 )?없/, "같음"],
    [/다른 앱도 하(므로|니까)[^\n]{0,10}적법/, "사례는 법적 보증이 아니다"],
  ];
  for (const f of DOCS) {
    const lines = R(f).split("\n");
    for (const [re, why] of FALSE_CLAIM) {
      lines.forEach((ln, i) => {
        const m = re.exec(ln);
        if (!m) return;
        // 「~가 아니다 / 쓰지 않는다」로 부정하는 문장은 이 저장소가 일부러 두는 단서다.
        if (/아니(다|고|라)|않는다|안 쓴다|쓰지 않|금지|말하지 않/.test(ln.slice(m.index, m.index + 60))) return;
        if (HIST.test(ln) || struckAt(ln, m.index) || sayOk(lines, i)) return;
        bad(`${f}:${i + 1} 법적 적합성을 보증하는 문구 — ${why}\n      "${ln.trim().slice(0, 100)}"`);
      });
    }
  }
  // 그리고 **결정 자체가 문서에 살아 있어야** 한다. 지우면 다음 사람이 다시 No-Go 로 되돌린다.
  for (const [f, re, what] of [
    [STAGE2, /## 22\. 2026-08-26 프로젝트 결정 — 결정 E 개정/, "결정 E 개정 절"],
    [STAGE2, /## 23\. 실제 운영 서비스 공개 방침 비교/, "실제 서비스 사례 비교 절"],
    ["CLAUDE.md", /해당 없음 — 사용자 결정으로 필수 범위에서 제외/, "상담 제외 판정"],
  ]) if (!re.test(R(f))) bad(`${f} 에 ${what} 가 없다 — 결정이 사라지면 옛 No-Go 가 되살아난다`);
  ok(`외부 전문가 상담 — 현재 조건 서술 0건 · 적합성 보증 문구 0건 · 결정 보존`);
}

// ── 33. **법률·사례 자체 검토 자료의 현재성** (2026-08-26 신설) ────────────
//
// 이 문서 하나가 낡으면 「무엇을 근거로 무엇을 결정했나」가 통째로 틀어진다. 다섯을 막는다.
{
  const t = R(PACKET), lines = t.split("\n");
  const PACKET_NOW_FALSE = [
    // ⚠️ **줄 단위 정규식으로는 못 잡는다**(2026-08-26 실측 — 첫 판이 이 돌연변이를 놓쳤다).
    //    제목은 한 줄, 「아직 고치지 않았다」는 다른 줄에 있다. 그래서 §10 **절 전체**를 잘라
    //    아래에서 따로 본다. 이 배열에는 줄 단위로 잡히는 것만 둔다.
    [/아직 고치지 않았다/, "8건은 2026-08-18 개정으로 해소됐다"],
    [/외부 전문가(\(변호사[^)]*\))?에게 그대로 전달하기 위한/, "전달을 현재 필수 절차로 말한다"],
    [/L1~L16[^\n]{0,30}(회신 대기|답을 기다)/, "L1~L16 은 세 상태로 분류됐다"],
    [/법령에 따라 따로 보관해야 하는 기록은 없/, "공식 법령 근거 없이 보관 의무 부재를 단정한다"],
    [/사례(가|는)[^\n]{0,20}(적법|법적 근거|보증)(하다|이다|된다)/, "사례를 법적 보증으로 쓴다"],
  ];
  for (const [re, why] of PACKET_NOW_FALSE) {
    lines.forEach((ln, i) => {
      const m = re.exec(ln);
      if (!m) return;
      if (HIST.test(ln) || struckAt(ln, m.index)) return;
      if (HIST.test(lines.slice(Math.max(0, i - 3), i).join(" "))) return;
      bad(`${PACKET}:${i + 1} 낡은/근거 없는 서술 — ${why}\n      "${ln.trim().slice(0, 100)}"`);
    });
  }
  // ── §10 은 **절 전체**를 잘라서 본다. 제목과 본문이 다른 줄에 있기 때문이다. ──────
  {
    const i10 = t.search(/^## 10\. /m);
    if (i10 < 0) bad(`${PACKET} 에 §10 절이 없다 — 해소 기록이 사라졌다`);
    else {
      const sec = t.slice(i10, t.indexOf("\n## ", i10 + 5));
      const head = sec.split("\n")[0];
      if (!/당시|해소/.test(head))
        bad(`${PACKET} §10 제목이 해소 기록임을 밝히지 않는다 — 현재 미해결로 읽힌다\n      "${head.trim()}"`);
      if (/^## 10\. 현재 /.test(head))
        bad(`${PACKET} §10 제목이 「현재 …불일치 8건」이다 — 8건은 2026-08-18 개정으로 해소됐다`);
      if (!/### 10-1\./.test(sec))
        bad(`${PACKET} 에 §10-1(지금도 남아 있는 사실 불일치)이 없다 — 해소와 잔여를 가르지 못한다`);
    }
  }

  // 반대 방향: 세 상태 분류 · 근거 출처 · 잔여 위험이 실제로 있어야 한다.
  for (const [re, what] of [
    [/### 12-0\. 세 상태 분류/, "L1~L16 세 상태 분류표(§12-0)"],
    [/① 프로젝트 결정 완료/, "상태 ①"],
    [/② 보수적 처리 완료/, "상태 ②"],
    [/③ 향후 기능 변경 시 재검토/, "상태 ③"],
    [/## 15\. 근거로 사용한 공식 자료와 실제 서비스 사례/, "근거 절(§15)"],
    [/## 16\. 잔여 위험 목록/, "잔여 위험 목록(§16)"],
    [/사례는 비교 근거이지 법적 보증이 아니다/, "사례의 지위를 못박는 문장"],
  ]) if (!re.test(t)) bad(`${PACKET} 에 ${what} 가 없다`);
  // L1~L16 이 **전부** 분류표에 올라와 있는가. 하나 빠지면 그 항목만 조용히 미분류로 남는다.
  {
    // ⚠️ **`### 12-0.` ~ `### 12-1.` 로 자르면 안 된다**(2026-08-26 실측 — 첫 판이 이 돌연변이를
    //    놓쳤다). 그 사이에는 **원래 질문 표**도 들어 있어서, 분류표에서 한 줄을 지워도
    //    질문 표의 같은 번호가 대신 잡혀 검사가 통과했다. **분류표 헤더에서 빈 줄까지**만 본다.
    const h = t.indexOf("| # | 상태 | 현재 프로젝트 결정 |");
    if (h < 0) bad(`${PACKET} §12-0 분류표의 헤더를 못 찾았다 — 표의 모양이 바뀌었다`);
    const tbl = h < 0 ? "" : t.slice(h, t.indexOf("\n\n", h));
    const listed = new Set([...tbl.matchAll(/\|\s*\*\*(L\d+)\*\*/g)].map((m) => m[1]));
    const missing = [];
    for (let i = 1; i <= 16; i++) if (!listed.has("L" + i)) missing.push("L" + i);
    if (missing.length) bad(`${PACKET} §12-0 분류표에 없는 항목: ${missing.join(" ")}`);
    // **아무것도 안 재는 검사**를 막는다 — 표를 지우면 0개가 되고 위 루프가 전부 실패해야 한다.
    if (listed.size < 16) bad(`${PACKET} §12-0 에서 뽑은 항목이 ${listed.size}개다 — 표의 모양이 바뀌었다`);
    else ok(`법률·사례 자료 — §10 해소 표기 · 세 상태 분류 ${listed.size}개 · 근거 출처 · 잔여 위험`);
  }
}

// ── 34. **2026-08-26 결정이 문서에서 되살아나지 않는가** (2026-08-26 신설) ──
//
// 무엇이 문제였나: 이번 결정 아홉 가지 중 여섯은 **문서 여러 곳에 흩어진 문장**으로만 존재한다
// (요금제 · Turnstile 상태 · 백업 주기 · 국외 이전 표현 · 세션 · 보유기간). 흩어진 문장은
// **한 곳만 고치면 나머지가 다음 세션에 그대로 되살아난다** — 이 저장소가 반복한 무늬다.
//
// ⚠️ **역사 기록은 지우면 안 된다.** 면제는 검사 10·32 와 같은 좁은 방식이다 —
//    역사 표식(`당시`·`역사 기록`·`⛔`·취소선)이나 정정 맥락이 앞뒤 2줄에 있으면 통과한다.
// ⚠️ **코드에서 파생되는 숫자(세션·보유기간)는 여기서 재지 않는다** — `test-policies` 13-a·13-b 가
//    상수를 읽어 방침과 대조한다. 여기는 **문서가 스스로 하는 주장**만 본다.
{
  // ⚠️ **면제를 같은 줄로만 좁힌다.** 처음에는 앞뒤 2줄 창을 봤는데, 이 저장소의 표는 옆 행마다
  //    `⛔` 와 「…이었다」가 있어서 **여덟 중 다섯이 그대로 통과했다**(실측). 창이 넓으면
  //    검사가 있는 척만 한다. 역사는 **그 줄 자신이** 밝혀야 한다 — 이 저장소의 표기 관례가
  //    이미 그렇다(`당시 사실` · `역사 기록` · `⛔` · 취소선).
  const NEG34 = /아니(다|고|라)|않는다|않았다|안 쓴다|쓰지 않|금지|말하지 않|못 했다|안 했다|없다/;
  //    ⚠️ **`⛔` 는 규칙에 따라 면제로 못 쓴다.** 금지 자체를 설명하는 줄에는 `⛔` 와 금지 문구가
  //       함께 있어서(「지금 상태를 「활성화 완료」로 쓰지 않는다」), `⛔` 를 면제로 쓰면 그 줄에
  //       거짓 주장을 하나 더 끼워 넣어도 통과한다 — 실측으로 그렇게 통과했다. 그런 규칙은
  //       세 번째 칸에 `false` 를 적어 **부정문과 취소선으로만** 면제한다.
  // ⛔ **네 번째 칸 `noNeg` 는 NEG34 면제를 끈다.** 금지 문구 **자신이 부정문**인 항목
  //    (「도메인이 없다」)은 NEG34 가 자기 표적을 면제해 **한 번도 발화할 수 없었다**
  //    (2026-09-04 · Codex 독립 검토가 잡았고 재현했다). 그런 항목은 역사 표기와
  //    취소선으로만 면제한다.
  const okAt = (ln, at, allowHist, noNeg = false) =>
    (allowHist && HIST.test(ln)) || struckAt(ln, at) || (!noNeg && NEG34.test(ln.slice(at, at + 60)));

  const STALE_26 = [
    // ① Turnstile — 원격 구성이 하나도 안 됐는데 「활성화 완료」로 적으면 안 된다.
    [/Turnstile[^\n]{0,40}(활성화 완료|구성 완료|등록 완료|적용 완료)/,
     "Turnstile 은 ①(로컬 준비)만 됐다 — widget·시크릿·운영 호스트 검증·실브라우저가 남는다 (2단계 §24-9)",
     false],
    // ② 요금제 — 사용자 선언을 원격 검증으로 승격하지 않는다.
    [/(요금제|플랜)[^\n]{0,30}(대시보드에서 확인했|원격에서 확인했|검증했다)/,
     "요금제는 사용자 선언이고 원격 대시보드 검증은 하지 않았다 (2단계 §12)"],
    // ③ 백업 — 매일 백업하지 않는다. 「정기 백업한다」로 되살아나면 방침이 거짓이 된다.
    [/(매일|일일|정기적으로)\s*백업(한다|합니다|하고 있)/,
     "백업은 migration 직전에만 만든다 (2단계 §24-5)"],
    // ④ 백업 — R2 만료가 정확한 삭제 시점이 아니다.
    [/(정확히\s*)?7일에\s*(완전\s*)?삭제/,
     "R2 는 만료 후 실제 삭제까지 통상 24시간이 더 걸릴 수 있다 (2단계 §24-5)"],
    // ⑤ 국외 이전 — APAC·한국을 저장 국가·관할로 단정하지 않는다.
    [/APAC[^\n]{0,16}(에 저장|에 보관|국가(이|다|입니다))/, "APAC 은 국가가 아니라 지역 이름이다 (2단계 §24-6)"],
    [/한국(에 저장|에 보관|\s*관할)(된다|입니다|이다)/, "한국 저장·한국 관할로 단정하지 않는다 (2단계 §24-6)"],
    // ⑥ 구글 — 초기 개방 대상이 아니다.
    [/구글[^\n]{0,24}(초기\s*)?(개방|출시)\s*(대상|목록)에?\s*(포함|있다)/,
     "구글은 초기 계정 개방 목록 밖이다 (2단계 §24-8)"],
    // ⑦ 문의 주소 — **2026-09-04 에 사실이 뒤집혔다.** `withshhh.com` 을 등록하고
    //    `privacy@withshhh.com` 의 실제 수신까지 확인했으므로, 이제 거짓이 되는 쪽은
    //    「아직 없다」다. ⛔ **옛 규칙은 정확히 반대를 금지하고 있었다** — 사실이 바뀌었는데
    //    검사를 안 뒤집으면, 고친 문서를 검사가 도리어 거부한다(실측: Codex 독립 검토가 잡았다).
    //    ⚠️ 역사 기록은 통과시킨다(셋째 칸 `true`) — 「당시 사실」을 지우게 만들면 안 된다.
    [/도메인[^\n]{0,10}(아직\s*)?(없다|없어|없으|없음|미보유)/,
     "전용 도메인은 2026-09-04 에 등록됐고 privacy@withshhh.com 이 실제로 수신한다 — 「없다」로 적지 않는다",
     true, true],
  ];

  for (const f of DOCS) {
    const lines = R(f).split("\n");
    for (const [re, why, allowHist = true, noNeg = false] of STALE_26)
      lines.forEach((ln, i) => {
        const m = re.exec(ln);
        if (m && !okAt(ln, m.index, allowHist, noNeg))
          bad(`${f}:${i + 1} ${why} — "${ln.trim().slice(0, 90)}"`);
      });
  }

  // 반대 방향: **결정 자체가 문서에서 사라지면** 위 금지 목록은 아무것도 안 재게 된다.
  const s2 = R(STAGE2);
  for (const [re, what] of [
    [/### 24-1\./, "§24-1 책임자"],
    [/### 24-3\./, "§24-3 보유기간 재계산"],
    [/### 24-5\./, "§24-5 백업"],
    [/### 24-8\./, "§24-8 OAuth 순서"],
    [/### 24-9\./, "§24-9 Turnstile 상태"],
    [/B1[^\n]{0,4}B9|\| B9 \|/, "백업 인수조건 B1~B9"],
    [/Workers Free/, "요금제(사용자 확인 기준)"],
  ]) if (!re.test(s2)) bad(`${STAGE2} 에 ${what} 가 없다 — 검사 34 가 아무것도 안 재게 된다`);

  // 자기검사 N22·N23 — ⑦ 은 **표적 자체가 부정문**이라 면제 규칙에 먹히기 쉽다.
  // 합성 입력으로 「발화한다」와 「역사는 통과한다」를 둘 다 잰다.
  {
    const e7 = STALE_26.find(([re]) => re.test("전용 도메인이 아직 없다"));
    if (!e7) bad("검사 34 에 문의 주소 항목(⑦)이 없다 — 이 자기검사가 아무것도 안 잰다");
    else {
      const fires = (ln) => {
        const m = e7[0].exec(ln);
        return !!m && !okAt(ln, m.index, e7[2], e7[3]);
      };
      if (!fires("| 현실 | **소유 도메인이 아직 없다**(사용자 확인). |"))
        bad("N22: 검사 34-⑦ 이 발화하지 않는다 — 부정문 면제(NEG34)가 자기 표적을 면제한다");
      if (fires("⚠️ **당시 사실(2026-08-26)**: 소유 도메인이 없어 개인 Gmail 을 적었다"))
        bad("N23: 검사 34-⑦ 이 역사 기록까지 막는다 — 「당시 사실」은 지우게 만들면 안 된다");
    }
  }

  ok(`2026-08-26 결정 ${STALE_26.length}종 — 문서에서 되살아난 곳 0건 · 결정 보존 · 자기검사 N22·N23`);
}

// ── 35. **운영 개인정보를 저장소에 두는 경로가 생기지 않는가** (2026-08-26 신설) ──
//
// 결정(2단계 §24-7): 정보주체 요청의 **원문·실명·전화번호를 Git 에 두지 않는다.**
// 대장은 저장소 밖의 암호화 파일이고 담는 것은 여섯 칸뿐이다.
//
// ⚠️ **파일 이름만 보는 검사다.** 「이 저장소에 그런 파일이 생기기 시작했나」를 재는 것이고,
//    내용까지 판정하지 않는다. 그래도 값이 있다 — 실제 사고는 대개 「임시로 하나 만들어 두기」로
//    시작하고, 그 순간을 잡는 것이 나중에 이력에서 지우는 것보다 훨씬 싸다.
{
  // ⚠️ **돌연변이 실행기의 임시 사본에서도 돌아야 한다.** 거기는 git 저장소가 아니라
  //    `git ls-files` 가 던진다 — 그때는 **복사된 트리 자체**를 훑는다. 실행기가 옮기는 것이
  //    정확히 추적 파일 목록이므로 재는 대상은 같다.
  const walk = (d, base = "") => readdirSync(new URL("../" + (base || "."), import.meta.url),
    { withFileTypes: true }).flatMap((e) => {
      const rel = base ? base + "/" + e.name : e.name;
      if (e.name === ".git" || e.name === "node_modules") return [];
      return e.isDirectory() ? walk(d, rel) : [rel];
    });
  let tracked;
  try {
    tracked = execSync("git ls-files", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n").filter(Boolean);
    if (!tracked.length) throw new Error("empty");
  } catch { tracked = walk(); }
  if (tracked.length < 50) bad(`검사 대상 파일이 ${tracked.length}개다 — 검사 35 가 아무것도 안 재고 있다`);
  const BANNED = [
    [/(^|\/)(requests?|inquiries|문의|요청)[-_]?(ledger|log|대장|기록)/i, "요청 대장으로 보이는 파일"],
    [/(^|\/)(privacy|개인정보)[-_]?(requests?|inbox|메일|문의)/i, "개인정보 요청 보관으로 보이는 파일"],
    [/(^|\/)(pii|personal[-_]?data|주민|신분증)/i, "개인정보 원문으로 보이는 파일"],
  ];
  for (const p of tracked)
    for (const [re, why] of BANNED)
      if (re.test(p)) bad(`${p} — ${why}가 추적되고 있다. 운영 개인정보는 저장소 밖이다 (2단계 §24-7)`);

  // 결정 자체가 살아 있는지도 함께 본다.
  for (const [f, re, what] of [
    [STAGE2, /request_id/, "운영대장 필드 목록"],
    [STAGE2, /중복 복사하지 않는다/, "원문 중복 저장 금지"],
    ["docs/OPS_RUNBOOK.md", /운영대장/, "runbook 의 대장 절차"],
  ]) if (!re.test(R(f))) bad(`${f} 에 ${what} 가 없다 — 검사 35 가 아무것도 안 재게 된다`);

  ok(`운영 개인정보 경로 — 추적 파일 ${tracked.length}개 중 0건 · 규칙 보존`);
}

// ── 36. **`KILLED` 조건 개수 주장은 코드 목록에서 파생한다** (2026-08-31 · G13) ──
//
// ⛔ 재현: 「필요충분조건은 **여덟**이다」라고 적어 둔 문장이 위협 94 가 조건 셋을 더한 순간
//    **한 번에 네 곳에서** 낡았다. 목록의 원본은 `_mutate-lib.mjs` 의 `KILLED_REQUIREMENTS`
//    하나이고, 문서가 개수를 주장하면 그 길이와 대조한다.
// ⚠️ **개수를 안 적는 것이 기본이다** — 이 검사는 「적었으면 맞아야 한다」만 강제한다.
{
  const { KILLED_REQUIREMENTS } = await import("./_mutate-lib.mjs");
  const NUM = { 하나: 1, 둘: 2, 셋: 3, 넷: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8,
                아홉: 9, 열: 10, 열하나: 11, 열둘: 12, 열셋: 13, 열넷: 14 };
  const CLAIM = /필요충분조건(?:은|이)?\s*\**\s*(\d+|하나|둘|셋|넷|다섯|여섯|일곱|여덟|아홉|열하나|열둘|열셋|열넷|열)\s*\**\s*(?:개|가지)?\s*(?:이다|다|입니다)/g;
  // 순수 함수로 빼서 **합성 입력으로 자기검사**한다 — 검사를 무력화하는 변이가 죽어야 한다.
  const killedCountProblems = (text, want) => {
    const out = [];
    for (const m of String(text).matchAll(CLAIM)) {
      const n = /^\d+$/.test(m[1]) ? +m[1] : NUM[m[1]];
      if (n !== want) out.push(`「${m[0].trim()}」 — 실제 목록은 ${want}개다`);
    }
    return out;
  };
  const want = KILLED_REQUIREMENTS.length;
  for (const f of DOCS)
    for (const why of killedCountProblems(R(f), want))
      bad(`${f} 가 KILLED 조건 개수를 잘못 적었다: ${why} (원본은 _mutate-lib.mjs 의 KILLED_REQUIREMENTS)`);

  // 자기검사 — 판정이 살아 있는지 합성 입력으로 잰다.
  const selfN = [
    ["G13-N1 아라비아 숫자", `필요충분조건은 ${want + 1}개다`, 1],
    ["G13-N2 한글 수사",     "필요충분조건은 **여덟**이다", want === 8 ? 0 : 1],
    ["G13-N3 정확한 값",     `필요충분조건은 ${want}개다`, 0],
    ["G13-N4 주장 없음",     "필요충분조건은 §0-21-2c 의 목록 전부다", 0],
  ];
  for (const [name, text, expect] of selfN) {
    const got = killedCountProblems(text, want).length;
    if (got !== expect) bad(`${name}: 자기검사가 ${got}건을 냈다 — ${expect}건이어야 한다`);
  }
  if (want < 8) bad(`KILLED_REQUIREMENTS 가 ${want}개다 — 설계서 §0-21-2c 보다 짧다`);
  ok(`KILLED 조건 개수 주장 == KILLED_REQUIREMENTS(${want}개) · 자기검사 4건`);
}

// ── 37. **「`close` = 프로세스 그룹 종료」류 문장 금지** (2026-08-31 · G14) ──
//
// ⛔ 위협 94 가 정확히 이 문장에서 나왔다 — Node 의 `'close'` 는 **그 자식 하나와 그 stdio** 만
//    보장하는데, 설계 한 줄이 그것을 「그룹이 사라졌다」로 읽었다. 그 표현이 다시 생기면 실패한다.
// ⚠️ **금지 표현을 설명하는 문장은 통과해야 한다** — 그래서 같은 줄의 ⛔ 를 면제로 본다
//    (기록을 지우게 만드는 검사는 나쁜 검사다).
{
  const groupCloseProblems = (text) => {
    const PATS = [
      [/`close`\s*를?\s*봤으므로[^\n]{0,20}그룹/, "close 를 그룹 종료의 증거로 읽는다"],
      [/그룹이?\s*종료됐다는\s*`close`/, "「그룹의 close」라는 말"],
      [/직전 그룹의\s*`close`\s*확인/, "같음"],
      [/`process\.kill\(pid,\s*0\)`\s*으로[^\n]{0,20}그룹[^\n]{0,10}부재/, "양수 PID 로 그룹 부재를 묻는다"],
      [/`close`\s*만으로[^\n]{0,16}(그룹|정리)[^\n]{0,10}(부재|완료|확정)했?다(?!고|는| 아니)/, "close 하나로 정리를 확정한다"],
    ];
    const out = [];
    String(text).split("\n").forEach((ln, i) => {
      for (const [re, why] of PATS) {
        if (!re.test(ln)) continue;
        if (/⛔|금지|아니다|틀렸|안 된다|읽지 않는다|쓰지 않는다/.test(ln)) continue;  // 금지를 설명하는 줄
        out.push({ line: i + 1, why, text: ln.trim().slice(0, 100) });
      }
    });
    return out;
  };
  for (const f of DOCS)
    for (const b of groupCloseProblems(R(f)))
      bad(`${f}:${b.line} ${b.why} — 위협 94 가 그 문장에서 나왔다\n      "${b.text}"`);

  // 자기검사 — 금지 표현과 면제가 둘 다 살아 있는지 합성 입력으로 잰다.
  const P1 = "다음 변이는 `close` 를 봤으므로 그룹이 종료된 뒤에 시작한다";
  const P2 = "`process.kill(pid, 0)` 으로 프로세스 그룹 부재를 확인한다";
  if (groupCloseProblems(P1).length !== 1) bad("G14-N1: 「close 를 봤으므로 그룹」을 못 잡는다");
  if (groupCloseProblems(P2).length !== 1) bad("G14-N2: 「양수 PID 로 그룹 부재」를 못 잡는다");
  if (groupCloseProblems("⛔ " + P1).length !== 0) bad("G14-P1: 금지를 설명하는 줄까지 실패시킨다");
  if (groupCloseProblems("직접 자식의 close 와 그룹 부재를 둘 다 본다").length !== 0)
    bad("G14-P2: 올바른 문장을 실패시킨다");
  ok("「close = 그룹 종료」류 표현 0건 · 자기검사 4건");
}

// ── 38. **정해진 결정을 다른 자리가 아직 「미정」이라고 말하지 않는다** (2026-09-08 · G16) ──
//
// ⛔ **같은 지적을 세 번 받았다**(Codex 독립 검토 25·26·27). 무늬가 매번 같았다 — 사용자 결정을
//    「정한 값」 표에 적고, **같은 것을 말하는 다른 자리(흐름표·단계표·인계서)를 안 고쳤다.**
//    그래서 다음 사람이 **이미 끝난 결정 앞에 다시 선다.**
// ⛔ **사람이 눈으로 옆자리를 훑는 방식은 세 번 실패했다** — 그래서 기계가 훑는다.
//    저장소 규칙 그대로다: 「같은 지적을 두 번 받으면 코드가 아니라 확인 방법이 틀린 것이다.」
//
// 재는 것: 「정한 값」 표에 오른 기호(`PWA3-*`·`ADM-*`)를 모으고, 그 기호가 **아직 열려 있다는
// 표현과 같은 줄(또는 바로 다음 줄)**에 있으면 실패시킨다.
// ⚠️ **역사 기록은 지우게 만들지 않는다** — 「당시 사실」류 표식이 **주장 앞에** 있으면 면제다.
// ⚠️ **보는 범위는 기호가 있는 줄과 그 뒤 `CTX_AFTER` 줄이다**(지금 2 · 검토 41 에서 1 → 2).
//    ⛔ **「같은 줄과 바로 다음 줄만」이라고 적지 않는다** — 그 서술은 낡았다(검토 43 · 사소).
// ⛔ **제목 줄은 면제가 아니다**(검토 28) — 낡은 「열려 있다」가 정확히 제목에 산다.
// ⚠️ **한계: 기호 없이 제목으로만 가리키는 줄은 이 검사(`staleOpenClaims`)가 못 잡는다.** 그래서
//    흐름표는 제목 대신 **기호**를 적는다 — 그래야 이 검사가 그 줄까지 덮는다.
//    ⚠️ **다만 「정해졌다」 구역 안의 기호 없는 줄은 아래 `openInDecidedBlocks()` 가 잡는다**
//    (검토 30 에서 더했다). ⛔ **「기호가 없으면 아무도 안 본다」로 읽지 않는다**(검토 43 · 사소).
// ⚠️ **이 검사는 사각지대가 생길 때마다 고쳐 왔고, 고칠 때마다 그것을 지키는 변이를 함께 뒀다** —
//    `D49`(수집 자체) · `D50`(「미정」 패턴) · `D51`·`D52`(제목 면제) · `D53`(문서 목록) ·
//    `D54`(결정 구역) · **`D55`(제목과 첫 표 사이의 거리)** · **`D56`(기호 줄 뒤 몇 줄까지 보나)**.
// ⛔ **네 회차 연속으로 이 검사를 고칠 때마다 그 변이들의 앵커가 낡았다** — 앵커를 코드 한 줄의
//    글자에 매다는 방식의 성질이다. 고친 뒤에는 **그 변이들을 반드시 다시 돌린다.**
{
  // ⚠️ 굵게 표시가 없어도 줍는다 — 서식 하나로 감시에서 빠지면 안 된다(검토 28 · 중요).
  const DECIDED_ROW = /^\|\s*\*{0,2}((?:PWA3|ADM)-\d+[a-z]?)\*{0,2}\s*\|/;
  // 순수 함수 둘로 빼서 **합성 입력으로 자기검사**한다.
  const decidedIds = (text) => {
    const out = new Set();
    let armed = -99, inTable = false;
    String(text).split("\n").forEach((ln, i) => {
      const isArm = /정한\s*값|확정한\s*(?:값|선택)/.test(ln);
      if (isArm) { armed = 0; inTable = false; }
      const row = /^\s*\|/.test(ln);
      // ⛔ **줄 수로 끊지 않는다**(검토 29·40) — 12줄 창이 두 번 구멍을 냈다:
      //    ① 표의 13번째 행부터 놓쳤고 ② **제목과 첫 표 사이가 13줄 넘으면 그 표를 통째로** 놓쳤다.
      //    이제 창이 아니라 **구역**으로 끊는다 — 무장한 뒤 처음 만난 표부터 그 표가 끝날 때까지.
      // ⛔ **표가 한 번 끝나면 무장을 푼다** — 안 그러면 뒤쪽 딴 표를 다시 줍는다.
      // ⛔ **다른 제목이 오면 그 자리에서 무장을 푼다** — 「정한 값」 제목이 소유하는 것은
      //    **다음 제목 전까지**이고, 그래야 줄 수를 안 세고도 뒤쪽 딴 표를 안 줍는다.
      if (!row) {
        if (inTable) armed = -99;
        else if (!isArm && /^#{1,6}\s/.test(ln)) armed = -99;
        inTable = false;
        return;
      }
      if (armed === -99) return;
      inTable = true;
      const m = ln.match(DECIDED_ROW);
      if (m) out.add(m[1]);
    });
    return out;
  };
  // ⚠️ **목록은 검토 28 이 뚫은 뒤 넓혔다** — 「미정」만 막으면 같은 뜻의 다른 말로 그냥 빠져나간다.
  const OPEN = [
    [/미정|미확정/, "「미정」"],
    [/결정\s*필요|정해야\s*한다|보류(?:다|한다|중)/, "「아직 정해야 한다」"],
    [/아직\s*안\s*정했다|아직\s*정하지\s*않았다|아직\s*안\s*정해졌다/, "「아직 안 정했다」"],
    [/아직\s*확인\s*안\s*했다|아직\s*확인하지\s*않았다/, "「아직 확인 안 했다」"],
    [/열려\s*있다|열려\s*있는/, "「열려 있다」"],
    [/선행조건[^\n]{0,20}(?:그대로\s*)?남아/, "「선행조건이 남아 있다」"],
    [/아직\s*(?:안\s*)?끝나지\s*않았다|아직\s*안\s*끝났다/, "「아직 안 끝났다」"],
    [/추후\s*정한다|나중에\s*정한다/, "「나중에 정한다」"],
    // ⛔ **검토 30 이 뚫은 여섯** — 전부 이 저장소에 실제로 남아 있던 문장이다.
    [/새로\s*열렸다|새로\s*열린/, "「새로 열렸다」"],
    [/정해진\s*것이\s*없다|정해진\s*바가\s*없다/, "「정해진 것이 없다」"],
    [/못\s*고른다|못\s*골랐다|고르지\s*못했다/, "「아직 못 고른다」"],
    [/다음\s*회차의\s*결정|다음\s*회차에\s*정한다/, "「다음 회차의 결정」"],
    [/정해지지\s*않았다|정해지지\s*않은/, "「아직 정해지지 않았다」"],
    [/정해져야\s*한다|확정되어야\s*한다/, "「정해져야 한다」"],
  ];
  const HIST = /당시\s*사실|당시\s*물음|첫\s*판|근거로\s*남긴다|되돌렸다|처음엔|옛\s*판|그때\s*무엇을|그때의\s*선택지/;
  // ⚠️ **기호가 있는 줄에서 몇 줄 뒤까지 같은 자리로 볼 것인가.** 2 는 「설명 한 줄을 끼워 넣는」
  //    회피를 막는 최소값이다(검토 41). ⛔ **더 늘리면 옆 항목의 문장까지 씌운다.**
  const CTX_AFTER = 2;
  const staleOpenClaims = (text, ids) => {
    const lines = String(text).split("\n");
    const out = [];
    lines.forEach((ln, i) => {
      // ⛔ **제목 줄을 통째로 면제하지 않는다**(검토 28 · 차단) — 낡은 「열려 있다」가 정확히
      //    제목에 산다. 제목도 「당시 사실」류 표식이 있어야 면제다.
      // ⚠️ 줄바꿈이 아니라 **공백**으로 잇는다 — 줄 단위 정규식(`[^\n]`)이 두 줄에 걸친 표현을
      //    그대로 보게 하려는 것이다(줄바꿈으로 이으면 G16-N2 가 안 잡힌다).
      // ⛔ **한 줄이 아니라 몇 줄 뒤까지 본다**(검토 41 · 중요) — 설명 한 줄만 끼워 넣으면
      //    같은 낡은 주장이 그냥 빠져나갔다. 창의 크기는 상수 하나가 소유한다.
      const tail = lines.slice(i + 1, i + 1 + CTX_AFTER);
      const ctx = [ln, ...tail].join(" ");
      for (const id of ids) {
        // ⚠️ 짧은 기호가 긴 기호 안에서 걸리지 않게 한다 — `PWA3-15` 와 `PWA3-15a` 는 다른 항목이다.
        if (!new RegExp(id + "(?![0-9a-z])").test(ln)) continue;
        for (const [re, why] of OPEN) {
          const m = ctx.match(re);
          if (!m) continue;
          // ⛔ **면제는 주장보다 앞에 있어야 한다**(검토 28 · 중요) — 꼬리의 「당시 사실」 한 마디가
          //    앞쪽 현재 주장까지 덮던 것이 이 검사의 구멍이었다.
          if (HIST.test(ctx.slice(0, m.index))) continue;
          // ⛔ **다음 줄이 딴 결정을 말하면 이 줄의 기호에 씌우지 않는다**(검토 30 · 중요).
          //    안 그러면 닫힌 `PWA3-X` 바로 아래에 열린 `PWA3-Y` 가 있다는 이유로 X 가 실패한다.
          if (m.index > ln.length) {
            const nx = tail.join(" ");
            const mine = new RegExp(id + "(?![0-9a-z])").test(nx);
            const other = [...ids].some((o) => o !== id && new RegExp(o + "(?![0-9a-z])").test(nx));
            if (!mine && other) continue;
          }
          out.push({ line: i + 1, id, why });
          return;
        }
      }
    });
    return out;
  };

  // ⛔ **기호가 같은 줄에 없으면 위 검사는 못 본다**(검토 30 · 차단) — 실제 모순 대부분이 그 무늬였다.
  //    문패가 같은 줄에 붙어 있을 때만 방을 찾는 경비원과 같다.
  // ⚠️ **그래서 범위로 잡는다** — 「정해졌다」·「정한 값」 제목 아래부터 **다음 제목 전까지**는
  //    결정이 끝난 구역이므로, 그 안의 열린 표현은 기호가 없어도 낡은 것이다.
  // ⚠️ **보존한 옛 선택지는 제 제목을 갖는다**(「### 근거 — 그때의 선택지와 대가」) — 제목이 바뀌는
  //    순간 구역이 끝나므로 그것들은 자동으로 면제다. ⛔ **면제를 따로 손으로 적지 않는다.**
  const DECIDED_HEAD = /^#{2,6}\s.*(?:정해졌다|정한\s*값|확정한\s*(?:값|선택))/;
  const HEAD = /^#{1,6}\s/;
  const openInDecidedBlocks = (text) => {
    const lines = String(text).split("\n");
    const out = [];
    let inBlock = false, head = 0;
    lines.forEach((ln, i) => {
      // ⚠️ 제목 줄 자체는 위 기호 검사가 본다 — 여기서는 구역만 연다.
      if (HEAD.test(ln)) { inBlock = DECIDED_HEAD.test(ln); head = i + 1; return; }
      if (!inBlock) return;
      for (const [re, why] of OPEN) {
        const m = ln.match(re);
        if (!m) continue;
        if (HIST.test(ln.slice(0, m.index))) continue;
        out.push({ line: i + 1, head, why });
        return;
      }
    });
    return out;
  };

  // ⚠️ **대상은 `DOCS` 보다 넓다** — 사용자 결정이 사는 곳은 설계서와 단계표이고, 그 둘은
  //    `DOCS` 에 없다. 세 회차 연속으로 낡은 자리가 **정확히 그 둘**이었다.
  // ⛔ **손으로 든 목록을 쓰지 않는다**(검토 29) — 새 결정 문서가 생기면 조용히 감시 밖이 된다.
  // ⛔ **바로 아래 `.md` 만 읽던 것을 고쳤다**(검토 30 · 중요) — 하위 폴더 문서가 조용히 감시 밖이었다.
  // ⛔ **`docs/history/` 만 뺀다. 실수가 아니라 선언이다** — 그 폴더의 존재 이유가 「지난 판」이고
  //    (`docs/history/README.md`), 거기까지 현재형으로 재면 역사 기록을 지우게 만든다.
  const walkDocs = (rel) => readdirSync(new URL("../" + rel, import.meta.url), { withFileTypes: true })
    .flatMap((e) => e.isDirectory()
      ? (rel === "docs" && e.name === "history" ? [] : walkDocs(rel + "/" + e.name))
      : (e.name.endsWith(".md") ? [rel + "/" + e.name] : []));
  const G16_DOCS = [...new Set([...DOCS, ...walkDocs("docs")])];
  const ids = new Set();
  for (const f of G16_DOCS) for (const id of decidedIds(R(f))) ids.add(id);
  if (ids.size < 5) bad(`「정한 값」 표에서 찾은 기호가 ${ids.size}개다 — 검사 38 이 아무것도 안 재고 있다`);
  for (const f of G16_DOCS)
    for (const b of staleOpenClaims(R(f), ids))
      bad(`${f}:${b.line} ${b.id} 는 「정한 값」에 올라 있는데 같은 자리가 ${b.why}라고 말한다 — `
        + "결정한 뒤에 옆자리를 안 고친 무늬다(검토 25·26·27)");
  for (const f of G16_DOCS)
    for (const b of openInDecidedBlocks(R(f)))
      bad(`${f}:${b.line} 은 ${b.head}줄의 「정해졌다」 구역 안인데 ${b.why}라고 말한다 — `
        + "결정을 적고 그 앞뒤 문장을 안 고친 무늬다(검토 30 · 차단)");

  // 자기검사 — 판정과 면제가 둘 다 살아 있는지 합성 입력으로 잰다.
  const D = new Set(["PWA3-15a", "ADM-4"]);
  const cases = [
    ["G16-N1 같은 줄",   "| 8 | 별명 | `PWA3-15a` 는 ⛔ **미정** 이다 |", 1],
    ["G16-N2 다음 줄",   "`PWA3-15a` 에는 착수 전 선행조건 둘이\n그대로 남아 있다", 1],
    ["G16-N3 다른 기호", "`PWA3-15` 는 ⛔ **미정** 이다", 0],
    ["G16-N4 제목 줄",   "### ⛔ 열려 있다 — **ADM-4**", 1],
    ["G16-N5 동의어",    "`ADM-4` 는 아직 끝나지 않았다", 1],
    ["G16-N6 꼬리 면제", "`ADM-4` 는 ⛔ **미정** 이다 — 당시 사실은 달랐다", 1],
    ["G16-P1 역사 면제", "⛔ **당시 사실**: `ADM-4` 는 ⛔ **미정** 이었다", 0],
    ["G16-P2 정상",      "| **PWA3-15a** | 어느 목록을 쓰나 | 나 — 큰 목록 |", 0],
    ["G16-P3 역사 제목", "### ⛔ **당시 사실** — 열려 있다 — **ADM-4**", 0],
    // 검토 29 가 뚫은 자리 — ⛔ 없는 「미정」과 같은 뜻의 다른 말.
    ["G16-N10 맨 미정",  "`ADM-4` 의 값은 미정이다", 1],
    ["G16-N11 미확정",   "`ADM-4` 는 아직 미확정 상태다", 1],
    ["G16-N12 보류",     "`ADM-4` 는 보류중이다", 1],
    ["G16-N13 정해야",   "`ADM-4` 는 다음 회차에 정해야 한다", 1],
    // 검토 30 이 뚫은 자리.
    ["G16-N17 새로열림",  "### ⛔ 새로 열렸다 — **ADM-4**", 1],
    ["G16-N18 정해지지",  "`ADM-4` 는 아직 정해지지 않았다", 1],
    ["G16-N19 못고른다",  "`ADM-4` 는 나는 아직 못 고른다", 1],
    ["G16-N20 다음회차",  "`ADM-4` 는 다음 회차의 결정이다", 1],
    ["G16-N21 정해져야",  "`ADM-4` 가 정해져야 한다", 1],
    // ⛔ **거짓 실패를 안 내는지도 잰다**(검토 30 · 중요) — 다음 줄이 딴 결정이면 씌우지 않는다.
    ["G16-P4 다음줄딴것", "`ADM-4` 는 정해졌다\n`PWA3-15a` 는 아직 미정이다", 1],
    // ⛔ **검토 41 이 뚫은 자리** — 설명 한 줄을 끼워 넣으면 그냥 빠져나갔다.
    ["G16-N26 한 줄 건너", "`ADM-4` 상태\n설명 한 줄\n아직 미정이다", 1],
    ["G16-P6 세 줄 뒤",   "`ADM-4` 상태\n설명 한 줄\n설명 두 줄\n아직 미정이다", 0],
  ];
  for (const [name, text, expect] of cases) {
    const got = staleOpenClaims(text, D).length;
    if (got !== expect) bad(`${name}: 자기검사가 ${got}건을 냈다 — ${expect}건이어야 한다`);
  }
  // ⛔ **기호 없는 현재형을 구역으로 잡는지 잰다**(검토 30 · 차단).
  const blk = openInDecidedBlocks("##### ✅ 정해졌다 — **ADM-4**\n값을 적었다\n무엇으로 셀지 아직 안 정했다");
  if (blk.length !== 1) bad(`G16-N22: 결정 구역 안의 기호 없는 현재형을 ${blk.length}건 잡았다 — 1건이어야 한다`);
  // ⛔ **보존한 옛 선택지는 제 제목이 있으므로 면제인지 잰다** — 아니면 역사를 지우게 만든다.
  const keep = openInDecidedBlocks("##### ✅ 정해졌다 — **ADM-4**\n값을 적었다\n### 근거 — 그때의 선택지\n나는 아직 못 고른다");
  if (keep.length !== 0) bad(`G16-P5: 보존한 옛 선택지 구역까지 잡는다(${keep.length}건) — 역사를 지우게 만든다`);
  // ⛔ **역사 보관소를 뺀 것이 선언인지 잰다** — 실수로 빠진 것과 구분한다.
  if (G16_DOCS.some((p) => p.startsWith("docs/history/")))
    bad("G16-N23: 역사 보관소가 검사 38 대상에 들어왔다 — 지난 판을 현재형으로 재게 된다");
  if (!G16_DOCS.includes("docs/SIGN-AUDIT.md"))
    bad("G16-N23: 문서 목록 파생이 docs 아래를 다 훑지 않는다");
  const found = decidedIds("#### ✅ 정한 값 — PWA3-9\n\n| 기호 | 무엇 | 정한 값 |\n|---|---|---|\n| **PWA3-9** | 무엇 | 값 |");
  // ⛔ **굵게 표시가 없어도 줍는지 따로 잰다** — 서식 하나로 감시에서 빠지면 안 된다(검토 28 · 중요).
  const plain = decidedIds("#### ✅ 정한 값\n| 기호 | 무엇 | 값 |\n|---|---|---|\n| PWA3-8 | 무엇 | 값 |");
  if (!plain.has("PWA3-8")) bad("G16-N7: 굵게 표시가 없는 결정 행을 못 줍는다 — 서식으로 감시를 피할 수 있다");
  const alt = decidedIds("#### 확정한 선택\n| **ADM-9** | 무엇 | 값 |");
  if (!alt.has("ADM-9")) bad("G16-N9: 「확정한 선택」 표를 못 줍는다");
  if (!found.has("PWA3-9")) bad("G16-N8: 「정한 값」 표에서 기호를 못 뽑는다 — 검사 38 이 빈 집합으로 돈다");
  // ⛔ **표가 길어도 끝까지 줍는지 잰다**(검토 29) — 옛 12줄 창은 13번째 행부터 놓쳤다.
  const rows = Array.from({ length: 20 }, (_, k) => "| **ADM-" + (k + 20) + "** | 무엇 | 값 |").join("\n");
  const long = decidedIds("#### ✅ 정한 값\n| 기호 | 무엇 | 값 |\n|---|---|---|\n" + rows);
  if (!long.has("ADM-39")) bad("G16-N14: 결정 표의 20번째 행을 못 줍는다 — 긴 표의 뒷부분이 감시 밖이다");
  // ⛔ **표가 끝나면 무장을 푼다** — 아무 표 행이나 줍기 시작하면 검사가 무의미해진다.
  const off = decidedIds("#### ✅ 정한 값\n| **ADM-7** | 무엇 | 값 |\n\n본문 한 줄\n\n| **ADM-8** | 딴 표 | 값 |");
  if (off.has("ADM-8")) bad("G16-N15: 「정한 값」과 상관없는 뒤쪽 표까지 줍는다 — 무장이 안 풀린다");
  // ⛔ **제목과 첫 표 사이가 멀어도 줍는지 잰다**(검토 40 · 중요) — 옛 12줄 창은 그 표를 통째로 놓쳤다.
  const far = decidedIds("#### ✅ 정한 값\n" + Array.from({ length: 13 }, (_, k) => "설명 " + (k + 1)).join("\n")
    + "\n| **ADM-41** | 무엇 | 값 |");
  if (!far.has("ADM-41")) bad("G16-N24: 「정한 값」 제목과 첫 표 사이가 멀면 그 표를 통째로 놓친다");
  // ⛔ **그래도 다음 제목 뒤의 표는 안 줍는지 잰다** — 줄 수 대신 구역으로 끊은 것이 맞는지 본다.
  const nextHead = decidedIds("#### ✅ 정한 값\n설명\n### 딴 제목\n| **ADM-42** | 딴 표 | 값 |");
  if (nextHead.has("ADM-42")) bad("G16-N25: 다음 제목 뒤의 딴 표까지 줍는다 — 구역이 안 끊긴다");
  // ⛔ **문서 목록을 손으로 들지 않는지 잰다**(검토 29) — 새 결정 문서가 조용히 감시 밖이 되면 안 된다.
  for (const must of ["docs/ROADMAP.md", "docs/PWA3_SHARED_API_DESIGN.md"])
    if (!G16_DOCS.includes(must)) bad("G16-N16: 검사 38 의 대상에 " + must + " 가 없다");
  // ⚠️ **한계를 그대로 적는다**(검토 28): 표를 「정한 값」·「확정한 값/선택」 말고 다른 이름으로 적거나,
  //    OPEN 목록에 없는 표현을 쓰면 못 잡는다. **목록은 언제나 늦는다** — 이 검사는 사람의 전수검토를
  //    대신하지 않고, 세 회차 연속 났던 그 무늬만 자동으로 막는다.
  ok(`정한 값 기호 ${ids.size}개 · 문서 ${G16_DOCS.length}개 · 낡은 「미정」류 0건 · 자기검사 ${cases.length + 12}건`);
}

// ── 39. **규칙 원장 — 규칙마다 원본 한 자리** (2026-09-15 · G17 · `PWA3-66` 나) ──
//
// ⛔ **같은 규칙을 여러 절에 본문으로 베껴 적고, 한 자리만 고치는 무늬가 여러 판 되풀이됐다**
//    (검토 72~79). 손으로 옆자리를 찾는 방식으로는 「베낀 자리 0」을 입증할 수 없다 — 그래서 센다.
// 재는 것(구조만 · ⛔ 한국어 뜻은 판정하지 않는다):
//   ⓐ 원장 표가 설계서에 정확히 하나 있고, 행마다 칸이 여섯이며 규칙 번호가 겹치지 않는다.
//   ⓑ 문서 어디서든 `[R-…]` 가리키기가 원장에 있는 번호만 가리킨다(죽은 참조 0).
//   ⓒ 검사 명세 표에 있는 검사 번호는 전부 원장 어느 행의 「재는 검사」 칸에 나온다(검사 쪽 외톨이 0) ·
//      원장이 적은 검사 번호는 전부 명세 표에 있다(없는 검사를 가리키지 않는다).
//   ⓓ 원장 행의 「재는 검사」 칸이 비어 있지 않다 — 검사가 없으면 「검사 없음 — 이유」라고 적는다.
//   ⓔ 원장 행의 「옛 문구」(낡은 사본의 지문)가 원장 밖에서 나오면 실패 — 단 역사 기록은 면제다.
//   ⓕ 「검사 없음 —」 조각이 정해진 세 모양이고 가리킨 뒤 단계 표 행 · 단계 · 출시 단계표 게이트가 실제로 있다(2026-11-04 · 회의 81).
// ⚠️ **한계**: 말을 바꿔 베낀 사본은 지문으로 못 잡는다 — 그것은 사람·독립 검토 몫이다.
//    ⛔ 「베낀 자리 0」을 이 검사의 통과로만 주장하지 않는다.
{
  const DESIGN = "docs/PWA3_SHARED_API_DESIGN.md";
  const RULE_ID = /^R-[A-Z]+-\d+[a-z]?$/;
  const REF = /\[(R-[A-Z]+-\d+[a-z]?)\]/g;
  const TEST_NO = /(?<![0-9A-Za-z-])[1-9]\d{2}[a-z]?(?![0-9a-z])/g;
  // 강조(**145**)도 번호로 읽는다 — 검토 84 · 중요.
  const SPEC_ROW = /^\|\s*\**\s*([1-9]\d{2}[a-z]?)\s*\**\s*\|\s*\**\s*(?:앱|운영)\s*\**\s*\|/;
  // 역사 표식 — 검사 38 의 목록에 「대체된 역사」를 더했다(정한 값 표의 대체된 행이 그 표식을 단다).
  const HIST = /당시\s*사실|당시\s*물음|첫\s*판|되돌렸다|처음엔|옛\s*판|그때\s*무엇을|그때의\s*선택지|대체된\s*역사/;
  // 역사 구역 제목 — 「근거 — 그때의 선택지」 구역만. ⛔ 「### PWA3-47 — …」 제목 전체를 면제하지 않는다 —
  // 그 아래에 현행 규칙을 적으면 통째로 숨었다(검토 84 · 중요). 선택지 기록은 선택지 표(options 블록)만 면제한다.
  const HIST_HEAD = /^#{2,6}\s.*(?:근거|당시\s*사실|당시\s*물음|그때의)/;
  const cells = (ln) => ln.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
  const parseLedger = (text) => {
    const lines = String(text).split("\n");
    const out = { errs: [], rows: [], start: -1, end: -1 };
    const s = lines.flatMap((l, i) => (l.trim() === "<!-- rules:start -->" ? [i] : []));
    const e = lines.flatMap((l, i) => (l.trim() === "<!-- rules:end -->" ? [i] : []));
    if (s.length !== 1 || e.length !== 1 || s[0] > e[0]) {
      out.errs.push(`원장 표지가 시작 ${s.length}개 · 끝 ${e.length}개다 — 각각 하나씩, 시작이 먼저여야 한다`);
      return out;
    }
    out.start = s[0]; out.end = e[0];
    const seen = new Set();
    for (let i = s[0] + 1; i < e[0]; i++) {
      const ln = lines[i];
      if (!/^\s*\|/.test(ln)) continue;
      if (/^\s*\|\s*-/.test(ln) || /^\s*\|\s*규칙\s*\|/.test(ln)) continue;   // 구분선 · 머리줄
      const c = cells(ln);
      if (c.length !== 6) { out.errs.push(`${i + 1}: 원장 행의 칸이 ${c.length}개다 — 여섯이어야 한다`); continue; }
      const [id, easy, body, dec, tests, prints] = c;
      const bare = id.replace(/\*/g, "");
      if (!RULE_ID.test(bare)) { out.errs.push(`${i + 1}: 규칙 번호 「${id}」가 R-영문-숫자 모양이 아니다`); continue; }
      if (seen.has(bare)) out.errs.push(`${i + 1}: 규칙 번호 ${bare} 가 원장에 두 번 있다`);
      seen.add(bare);
      if (!easy || /`|§|[A-Z]{2,}/.test(easy)) out.errs.push(`${i + 1}: ${bare} 의 「쉬운 말」이 비었거나 코드·절 번호·대문자 약어를 담았다`);
      if (!body) out.errs.push(`${i + 1}: ${bare} 의 규칙 본문이 비었다`);
      if (!dec || dec === "—") out.errs.push(`${i + 1}: ${bare} 의 「나온 결정」 칸이 비었다 — 없으면 「—」가 아니라 출처를 적는다`);
      const tnos = tests.match(TEST_NO) || [];
      if (!tnos.length && !/^검사\s*없음\s*—\s*\S/.test(tests))
        out.errs.push(`${i + 1}: ${bare} 의 「재는 검사」가 번호도 「검사 없음 — 이유」도 아니다`);
      const fps = prints === "—" ? [] : [...prints.matchAll(/「([^」]+)」/g)].map((m) => m[1]);
      if (prints !== "—" && !fps.length) out.errs.push(`${i + 1}: ${bare} 의 「옛 문구」가 「—」도 「…」 목록도 아니다`);
      out.rows.push({ line: i + 1, id: bare, tests: tnos, prints: fps });
    }
    if (!out.rows.length) out.errs.push("원장에 규칙 행이 0개다 — 검사 39 가 아무것도 안 재고 있다");
    return out;
  };
  // 원장 밖에서 역사가 아닌 줄만 돌려준다 — 제목이 역사 구역을 열면 다음 같은 급 이상의 제목까지 면제다.
  const liveLines = (text, led) => {
    const lines = String(text).split("\n");
    const out = [];
    let histLevel = 0, inOpts = false;
    lines.forEach((ln, i) => {
      if (ln.trim() === "<!-- options:start -->") inOpts = true;
      if (ln.trim() === "<!-- options:end -->") { inOpts = false; return; }
      if (inOpts) return;
      const h = ln.match(/^(#{1,6})\s/);
      if (h) {
        const lv = h[1].length;
        if (histLevel && lv <= histLevel) histLevel = 0;
        if (!histLevel && HIST_HEAD.test(ln)) histLevel = lv;
      }
      if (led && i >= led.start && i <= led.end) return;
      if (histLevel) return;
      out.push({ n: i + 1, ln });
    });
    return out;
  };
  const staleCopies = (text, led) => {
    const out = [];
    const prints = led.rows.flatMap((r) => r.prints.map((p) => ({ id: r.id, p })));
    for (const { n, ln } of liveLines(text, led))
      for (const { id, p } of prints) {
        const at = ln.indexOf(p);
        if (at < 0) continue;
        // ⛔ 면제는 문구보다 **앞**에 있어야 한다 — 꼬리의 「당시 사실」이 앞쪽 현재 주장까지 덮지 않게(검사 38 과 같은 규칙).
        if (HIST.test(ln.slice(0, at))) continue;
        out.push({ line: n, id, p });
      }
    return out;
  };
  // 역사 구역의 표 행은 명세가 아니다 — 현행 행을 지우고 역사 구역에 같은 번호를 두면 통과하던 구멍(검토 84 · 중요).
  const specTests = (text, led) => {
    const s = new Set();
    // 명세 표는 머리줄이 「번호 | 갈래 | 무엇을 재나」인 표뿐이다 — 같은 모양의 위협 표(95~)를 검사로 읽지 않게.
    let inSpec = false;
    for (const { ln } of liveLines(text, led)) {
      if (!/^\s*\|/.test(ln)) { inSpec = false; continue; }
      if (/^\|\s*번호\s*\|\s*갈래\s*\|\s*무엇을\s*재나/.test(ln)) { inSpec = true; continue; }
      const m = inSpec && ln.match(SPEC_ROW);
      if (m) s.add(m[1]);
    }
    return s;
  };
  const ledgerProblems = (text, otherTexts = []) => {
    const led = parseLedger(text);
    const errs = [...led.errs];
    if (led.start < 0) return errs;
    const known = new Set(led.rows.map((r) => r.id));
    for (const [name, t] of [["설계서", text], ...otherTexts])
      String(t).split("\n").forEach((ln, i) => {
        for (const m of ln.matchAll(REF))
          if (!known.has(m[1])) errs.push(`${name}:${i + 1} 이 없는 규칙 [${m[1]}] 를 가리킨다`);
      });
    const spec = specTests(text, led);
    const inLedger = new Set(led.rows.flatMap((r) => r.tests));
    for (const t of spec) if (!inLedger.has(t)) errs.push(`검사 ${t} 가 원장 어느 규칙에도 안 붙어 있다 — 외톨이 검사`);
    for (const r of led.rows)
      for (const t of r.tests) if (!spec.has(t)) errs.push(`${r.id} 가 명세 표에 없는 검사 ${t} 를 적었다`);
    for (const b of staleCopies(text, led))
      errs.push(`설계서:${b.line} 에 ${b.id} 의 옛 문구 「${b.p}」가 역사 표식 없이 남아 있다 — 원장을 가리키게 고친다`);
    return errs;
  };

  // 가리키기는 설계서 밖(단계표·인계 문서)에도 생긴다 — 검사 38 과 같은 방식으로 docs 아래를 훑는다(역사 보관소 제외).
  const walk = (rel) => readdirSync(new URL("../" + rel, import.meta.url), { withFileTypes: true })
    .flatMap((e) => e.isDirectory()
      ? (rel === "docs" && e.name === "history" ? [] : walk(rel + "/" + e.name))
      : (e.name.endsWith(".md") ? [rel + "/" + e.name] : []));
  const otherDocs = [...new Set([...DOCS, ...walk("docs")])].filter((p) => p !== DESIGN).map((p) => [p, R(p)]);
  const found = ledgerProblems(R(DESIGN), otherDocs);
  for (const m of found) bad("G17 " + m);
  const led = parseLedger(R(DESIGN));
  // 원장 행을 통째로 지우면 참조도 검사 번호도 없는 행은 아무 판정에도 안 걸린다(검토 84 · 중요).
  // 그래서 규칙 번호를 여기 한 번 더 둔다 — ⛔ 원장에 행을 더하거나 빼면 이 목록도 같이 고친다(두 자리가 어긋나는 것을 잡는다).
  const RULE_REGISTRY = `
    R-SYM-1 R-SES-1 R-SES-2 R-ACC-1 R-ACC-2 R-APP-1 R-APP-2 R-APP-3 R-APP-4 R-APP-5 R-APP-6 R-APP-7 R-APP-8 R-APP-9
    R-APP-10 R-APP-11 R-APP-12 R-APP-13 R-ADM-1 R-NICK-1 R-PROV-1 R-PROV-2 R-PROV-3 R-PROV-4 R-DI-1 R-DB-1 R-DB-2 R-DB-3
    R-DB-4 R-ERR-1 R-ERR-2 R-ERR-3 R-ERR-4 R-ERR-5 R-ERR-6 R-ERR-7 R-ERR-8 R-ERR-9 R-ERR-10 R-ERR-11 R-ERR-12 R-ST-1
    R-ST-2 R-ST-3 R-ST-4 R-ST-5 R-ST-6 R-ST-7 R-ST-8 R-ST-9 R-ST-10 R-HUM-1 R-SC-1 R-NUM-1 R-MIG-1 R-KEY-1 R-KEY-2 R-KEY-3
    R-KEY-4 R-KEY-5 R-KEY-6 R-DUP-1 R-TIX-1 R-RES-1 R-DEL-1 R-DEL-2 R-DEL-3 R-DEL-4 R-DEL-5 R-DEL-6 R-DEL-7 R-DEL-8 R-DEL-9 R-IDV-1 R-IDV-2 R-IDV-3
    R-BK-1 R-BK-2 R-BK-3 R-BK-4 R-BK-5 R-NA-1 R-SEAL-1 R-SEAL-2 R-SEAL-3 R-SEAL-4 R-SEAL-5 R-SEAL-6 R-SEAL-7 R-SEAL-8
    R-SEAL-9 R-SEAL-10 R-OUT-1 R-LOST-1 R-LOST-2 R-STUCK-1
  `.trim().split(/\s+/);
  const regDiff = (rows, reg) => {
    const have = new Set(rows.map((r) => r.id));
    return [...reg.filter((x) => !have.has(x)).map((x) => `원장에서 ${x} 가 사라졌다 — 목록과 원장을 함께 고친다`),
      ...[...have].filter((x) => !reg.includes(x)).map((x) => `원장에 목록에 없는 ${x} 가 생겼다 — 목록과 원장을 함께 고친다`)];
  };
  for (const m of regDiff(led.rows, RULE_REGISTRY)) bad("G17 " + m);
  if (regDiff([{ id: "R-AB-1" }], ["R-AB-1", "R-AB-2"]).length !== 1 || regDiff([{ id: "R-AB-1" }, { id: "R-AB-3" }], ["R-AB-1"]).length !== 1)
    bad("G17-N16 규칙 목록 대조가 사라진 행이나 늘어난 행을 못 잡는다");

  // 자기검사 — 판정과 면제가 둘 다 살아 있는지 합성 입력으로 잰다.
  const H = "| 규칙 | 쉬운 말 | 규칙 본문 | 나온 결정 | 재는 검사 | 옛 문구 |\n|---|---|---|---|---|---|\n";
  const L = (rows) => "<!-- rules:start -->\n" + H + rows + "\n<!-- rules:end -->\n";
  const SPEC = "| 번호 | 갈래 | 무엇을 재나 | 결정 |\n|---|---|---|---|\n| 115 | 앱 | 잰다 | 가 |\n";
  const good = L("| R-AB-1 | 한 번만 쓴다 | 한 번만 | 가 | 115 | 「두 번 써도 된다」 |");
  const g17 = [
    ["G17-P1 정상", good + SPEC + "본문은 [R-AB-1] 을 가리킨다\n", 0],
    ["G17-N1 표지 없음", SPEC, 1],
    ["G17-N2 번호 겹침", L("| R-AB-1 | 가 | 가 | 가 | 115 | — |\n| R-AB-1 | 나 | 나 | 나 | 115 | — |") + SPEC, 1],
    ["G17-N3 죽은 참조", good + SPEC + "[R-ZZ-9] 를 보라\n", 1],
    ["G17-N4 외톨이 검사", good + SPEC + "| 116 | 앱 | 잰다 | 나 |\n", 1],
    ["G17-N5 없는 검사", L("| R-AB-1 | 가 | 가 | 가 | 115 · 119 | — |") + SPEC, 1],
    ["G17-N6 검사 칸 빔", L("| R-AB-1 | 가 | 가 | 가 | 없다 | — |") + SPEC, 1],
    ["G17-P2 검사 없음 이유", L("| R-AB-1 | 가 | 가 | 가 | 115 | — |\n| R-AB-2 | 나 | 나 | 나 | 검사 없음 — 이름 규칙이다 | — |") + SPEC, 0],
    ["G17-N7 옛 문구 사본", good + SPEC + "여기서는 두 번 써도 된다고 적었다\n본문에 「두 번 써도 된다」가 남았다\n", 1],
    ["G17-P3 역사 줄 면제", good + SPEC + "⛔ 당시 사실: 「두 번 써도 된다」였다\n", 0],
    ["G17-N8 꼬리 면제 금지", good + SPEC + "「두 번 써도 된다」 — 당시 사실은 달랐다\n", 1],
    ["G17-P4 선택지 표 면제", good + SPEC + "### PWA3-47 — 무엇이 먼저인가\n<!-- options:start -->\n| 가 | 「두 번 써도 된다」 |\n<!-- options:end -->\n## 13. 다음 장\n", 0],
    ["G17-N12 표식 없는 선택지 제목은 면제 아님", good + SPEC + "### PWA3-47 — 무엇이 먼저인가\n지금 규칙: 「두 번 써도 된다」\n", 1],
    ["G17-P5 당시 물음 제목 면제", good + SPEC + "### PWA3-47 — 무엇이 먼저인가 ⛔ 당시 물음\n「두 번 써도 된다」\n## 13. 다음 장\n", 0],
    ["G17-N13 역사 구역의 명세 행", L("| R-AB-1 | 가 | 가 | 가 | 115 · 116 | — |") + SPEC + "## 근거 — 그때의 표\n| 번호 | 갈래 | 무엇을 재나 | 결정 |\n| 116 | 앱 | 잰다 | 가 |\n", 1],
    ["G17-P6 위협 표는 명세 아님", good + SPEC + "\n| 번호 | 갈래 | 무엇이 일어나나 | 어떻게 막나 |\n| 116 | 앱 | 샌다 | 막는다 |\n", 0],
    ["G17-N14 강조한 명세 번호", good + SPEC.trimEnd() + "\n| **116** | 앱 | 잰다 | 나 |\n", 1],
    ["G17-N15 결정 칸이 줄표", L("| R-AB-1 | 가 | 가 | — | 115 | — |") + SPEC, 1],
    ["G17-N9 구역이 끝난 뒤", good + SPEC + "### PWA3-47 — 무엇이 먼저인가\n기록\n## 13. 다음 장\n「두 번 써도 된다」\n", 1],
    ["G17-N10 쉬운 말에 코드", L("| R-AB-1 | `ticket` 을 쓴다 | 가 | 가 | 115 | — |") + SPEC, 1],
    ["G17-N11 다른 문서 죽은 참조", good + SPEC, 1, [["다른문서", "[R-QQ-1]"]]],
  ];
  for (const [name, text, expect, others] of g17) {
    const got = ledgerProblems(text, others || []).length;
    if ((got > 0 ? 1 : 0) !== expect) bad(`${name}: 자기검사가 ${got}건을 냈다 — ${expect ? "1건 이상" : "0건"}이어야 한다`);
  }

  // ⓕ **「검사 없음」 칸의 모양**(2026-11-04 · 회의 81 · 사용자 결정 가) — 마감 기준 ④ 의 새 뜻은
  //    「검사 명세 번호가 있거나, 지금 검사할 수 없는 이유 · 담당 단계 · 그 전까지 막을 동작이 기록돼 있다」다.
  //    그래서 원장 칸의 「검사 없음 —」 조각은 셋 가운데 하나여야 한다:
  //      (가) 「검사 없음 — 잴 수 없음: 이유」
  //      (나) 「검사 없음 — <단계> 몫: 무엇을 잴지 → 뒤 단계 표 「행 머리」」 — 그 행이 §13 「뒤 단계로 옮긴 것」 표에
  //           정확히 하나 있고 그 행의 「맡을 단계」 칸에 적은 단계가 다 있어야 한다(그 전까지의 동작은 그 행의 넷째 칸이다)
  //      (다) 「검사 없음 — 운영 확인: 이유 → 출시 단계표 게이트 「번호」」 — 그 번호가 `docs/ROADMAP.md` 에 있어야 한다
  // ⛔ **이 검사는 ④ 를 참으로 만들지 않는다** — 칸의 모양과 가리킨 행이 있는지만 재고, 그 검사가 정말 그 규칙을
  //    재는지(짝)는 재지 않는다. 그것은 사람과 독립 검토의 전수 대조 몫이다(설계서 §13 의 ④ 판정).
  const DEFER_HEAD = "**뒤 단계로 옮긴 것**";
  const STAGE = /(?:PWA|APP)-\d+[A-Z]?/g;
  const deferRows = (text) => {
    const lines = String(text).split("\n");
    const h = lines.findIndex((l) => l.includes(DEFER_HEAD));
    if (h < 0) return null;
    let i = h + 1;
    while (i < lines.length && !/^\|/.test(lines[i])) i++;
    const rows = [];
    for (; i < lines.length && /^\|/.test(lines[i]); i++) {
      if (/^\|\s*-/.test(lines[i]) || /^\|\s*무엇\s*\|/.test(lines[i])) continue;
      const c = cells(lines[i]);
      rows.push({ what: (c[0] || "").replace(/[*`]/g, ""), stage: (c[1] || "").replace(/[*`]/g, ""), rest: c.slice(2, 5) });
    }
    return rows;
  };
  const shapeProblems = (text, roadmap) => {
    const errs = [];
    const led = parseLedger(text);
    const defer = deferRows(text);
    if (!defer) return ["설계서에 「뒤 단계로 옮긴 것」 표가 없다"];
    const lines = String(text).split("\n");
    for (const r of led.rows) {
      const parts = cells(lines[r.line - 1])[4].split(/검사\s*없음\s*—\s*/).slice(1);
      for (const p of parts) {
        if (/^잴\s*수\s*없음:\s*\S/.test(p)) continue;
        let m = p.match(/^운영\s*확인:\s*[^→]*\S\s*→\s*출시\s*단계표\s*게이트\s*「([^」]+)」/);
        if (m) {
          // 게이트는 출시 단계표의 표 행 첫 칸(굵게 · 지운 줄 포함)이어야 한다 — 글 속 언급은 게이트가 아니다(검토 262).
          const gid = m[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          if (!new RegExp(`^\\|\\s*(?:~~)?\\*\\*${gid}\\*\\*`, "m").test(String(roadmap)))
            errs.push(`${r.line}: ${r.id} 가 가리킨 출시 단계표 게이트 ${m[1]} 의 표 행이 없다`);
          continue;
        }
        m = p.match(/^((?:PWA|APP)-\d+[A-Z]?(?:\s*·\s*(?:PWA|APP)-\d+[A-Z]?)*)\s*몫:\s*[^→]*\S\s*→\s*뒤\s*단계\s*표\s*「([^」]+)」/);
        if (!m) { errs.push(`${r.line}: ${r.id} 의 「검사 없음」이 정해진 세 모양(잴 수 없음 · 단계 몫 → 뒤 단계 표 · 운영 확인 → 게이트)이 아니다`); continue; }
        const hit = defer.filter((d) => d.what.startsWith(m[2]));
        if (hit.length !== 1) { errs.push(`${r.line}: ${r.id} 가 가리킨 뒤 단계 표 행 「${m[2]}」가 ${hit.length}개다 — 정확히 하나여야 한다`); continue; }
        if (hit[0].rest.length !== 3 || hit[0].rest.some((x) => !x || /^[—-]$/.test(x.trim())))
          errs.push(`${r.line}: ${r.id} 가 가리킨 뒤 단계 표 「${m[2]}」 행의 확인 방법 · 출시를 막나 · 그 전까지의 동작 가운데 빈 칸이 있다`);
        for (const s of m[1].match(STAGE)) if (!(hit[0].stage.match(STAGE) || []).includes(s))
          errs.push(`${r.line}: ${r.id} 는 ${s} 몫이라 적었는데 뒤 단계 표 「${m[2]}」 행의 맡을 단계에 ${s} 가 없다`);
      }
    }
    return errs;
  };
  for (const m of shapeProblems(R(DESIGN), R("docs/ROADMAP.md"))) bad("G17 " + m);
  {
    const DT = (rows) => "- ✅ **뒤 단계로 옮긴 것** — 표\n\n| 무엇 | 맡을 단계 | 확인 방법 | 출시를 막나 | 그 전까지의 동작 |\n|---|---|---|---|---|\n" + rows + "\n\n끝\n";
    const ROW = "| 원장 검사 칸 — 가 길([R-AB-1]) | `PWA-4` | 쓴다 | 막는다 | 내보내지 않는다 |\n| 원장 검사 칸 — 나 방식 | `APP-1`·`APP-2` | 여쭌다 | 막는다 | 내보내지 않는다 |";
    const RM = "| ~~**R9-a**~~ ✅ 닫혔다 |\n그 뒤 R9-b 를 잰다\n";
    const one = (cell) => L(`| R-AB-1 | 가 | 가 | 가 | ${cell} | — |`) + DT(ROW);
    const shapes = [
      ["G17-P7 잴 수 없음", one("검사 없음 — 잴 수 없음: 이름 규칙이다"), 0],
      ["G17-P8 단계 몫", one("검사 없음 — PWA-4 몫: 새로 쓴다 → 뒤 단계 표 「원장 검사 칸 — 가 길」"), 0],
      ["G17-P9 두 단계 몫", one("검사 없음 — APP-1 · APP-2 몫: 정한 뒤 쓴다 → 뒤 단계 표 「원장 검사 칸 — 나 방식」"), 0],
      ["G17-P10 운영 확인", one("검사 없음 — 운영 확인: 사람이 콘솔에서 본다 → 출시 단계표 게이트 「R9-a」"), 0],
      ["G17-P11 번호와 섞임", one("115 · 나머지는 검사 없음 — 잴 수 없음: 결정이다 · 그 밖은 검사 없음 — PWA-4 몫: 쓴다 → 뒤 단계 표 「원장 검사 칸 — 가 길」"), 0],
      ["G17-N17 이유만 적은 옛 모양", one("검사 없음 — 이름 규칙이다"), 1],
      ["G17-N18 없는 뒤 단계 행", one("검사 없음 — PWA-4 몫: 쓴다 → 뒤 단계 표 「원장 검사 칸 — 다 길」"), 1],
      ["G17-N19 단계가 행과 다름", one("검사 없음 — APP-3 몫: 쓴다 → 뒤 단계 표 「원장 검사 칸 — 가 길」"), 1],
      ["G17-N20 없는 게이트", one("검사 없음 — 운영 확인: 본다 → 출시 단계표 게이트 「R7-z」"), 1],
      ["G17-N21 행을 안 가리킴", one("검사 없음 — PWA-4 몫: 나중에 쓴다"), 1],
      ["G17-N22 섞인 칸의 둘째 조각이 옛 모양", one("115 · 나머지는 검사 없음 — 결정이다"), 1],
      ["G17-N24 뒤 단계 행의 그 전 동작이 빔", L("| R-AB-1 | 가 | 가 | 가 | 검사 없음 — PWA-4 몫: 쓴다 → 뒤 단계 표 「원장 검사 칸 — 다 길」 | — |") + DT(ROW + "\n| 원장 검사 칸 — 다 길 | `PWA-4` | 쓴다 | 막는다 | — |"), 1],
      ["G17-N25 뒤 단계 행의 확인 방법이 빔", L("| R-AB-1 | 가 | 가 | 가 | 검사 없음 — PWA-4 몫: 쓴다 → 뒤 단계 표 「원장 검사 칸 — 다 길」 | — |") + DT(ROW + "\n| 원장 검사 칸 — 다 길 | `PWA-4` |  | 막는다 | 내보내지 않는다 |"), 1],
      ["G17-N26 게이트가 글 속에만 있음", one("검사 없음 — 운영 확인: 본다 → 출시 단계표 게이트 「R9-b」"), 1],
      ["G17-N23 뒤 단계 표가 없음", L("| R-AB-1 | 가 | 가 | 가 | 검사 없음 — 잴 수 없음: 이름 규칙이다 | — |"), 1],
    ];
    for (const [name, text, expect] of shapes) {
      const got = shapeProblems(text, RM).length;
      if ((got > 0 ? 1 : 0) !== expect) bad(`${name}: 자기검사가 ${got}건을 냈다 — ${expect ? "1건 이상" : "0건"}이어야 한다`);
    }
    g17.push(...shapes);   // 자기검사 수에 함께 센다
  }
  ok(`규칙 원장 ${led.rows.length}행 · 옛 문구 ${led.rows.reduce((a, r) => a + r.prints.length, 0)}개 · `
    + `검사 번호 ${specTests(R(DESIGN), led).size}개가 전부 원장에 붙음 · 죽은 참조 0 · 자기검사 ${g17.length}건 `
    + "· 「검사 없음」 칸 모양 셋 · 가리킨 뒤 단계 표 행 있음 (⚠️ 말을 바꾼 사본은 못 잡는다 · ⛔ 짝이 맞는지는 재지 않는다)");
}

// ── 40. **설계서가 깃허브 화면에서 원문과 다르게 그려지는 모양 셋** (2026-11-03 · 회의 77 · 결정 4 乙) ──
//
// ⛔ **화면 확인은 확인하는 경계가 가리키는 줄만 원문과 맞대 봐서, 문서 전체의 얼룩을 놓쳤다** —
//    굵게 대신 별표가 찍힌 표 14 행 · 본문 71 쌍, 칸이 넘쳐 근거 글자가 잘린 근거표 6 행, 표에 붙어
//    가짜 행이 된 문장 1 곳(회의 77). 고친 뒤 다시 생기지 않게 원문에서 세 모양을 센다:
//   ⓐ 낫표 뒤 `**` 바로 다음에 한글 — GFM 은 문장부호 뒤 · 글자 앞의 `**` 를 닫는 표시로 읽지 않는다.
//   ⓑ 표 머리보다 칸이 많은 행 — 코드 안이라도 빗금 없는 `|` 는 칸을 나누고, 넘친 칸은 화면에서 버려진다.
//   ⓒ 표 바로 뒤 빈 줄 없이 붙은 일반 문장 — 화면은 그 문장을 표의 행으로 그린다(GFM 예시 202).
//      제목 · 목록 · 인용 · HTML 주석 · 울타리 · 태그처럼 새 덩어리를 여는 줄은 붙어도 된다.
// ⚠️ **한계**: 물결 짝(한 겹 `~` 두 개가 취소선이 되는 것)은 세지 않는다 — 간단한 탐색은 후보 14 중 7 이
//    헛경보였다(회의 77). ⓐ 는 낫표 밖의 굵게 깨짐(`)**는` 등)을 못 본다. ⛔ **통과해도 깃허브 화면 확인은
//    그대로 필요하다.**
{
  const FILE = "docs/PWA3_SHARED_API_DESIGN.md";
  // 코드 스팬 안을 같은 길이의 밑줄로 지운다 — ⓐ 는 코드 안을 보지 않는다(ⓑ 는 코드 안 `|` 도 칸으로 센다).
  const unCode = (l) => l.replace(/(`+)(.+?)\1/g, (m) => "_".repeat(m.length));
  const cells = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).length;
  const NEW_BLOCK = /^(#{1,6}\s|\s*(?:[-*+]|\d+\.)\s|>|<!--|```|<\/?[A-Za-z])/;
  function smudges(text) {
    const out = []; let fence = false, head = null;
    const lines = text.split("\n");
    lines.forEach((l, i) => {
      if (l.startsWith("```")) { fence = !fence; head = null; return; }
      if (fence) return;
      if (/」\*\*[가-힣]/.test(unCode(l))) out.push(`${i + 1}: ⓐ 낫표 뒤 「**」 다음에 한글 — 화면에 별표가 그대로 찍힌다`);
      if (l.startsWith("|")) {
        if (head === null) head = cells(l);
        else if (!/^\|[\s:|-]+\|\s*$/.test(l) && cells(l) > head)
          out.push(`${i + 1}: ⓑ 표 머리 ${head} 칸보다 많은 ${cells(l)} 칸 — 넘친 칸이 화면에서 버려진다(코드 안 「|」 는 「\\|」)`);
        const next = lines[i + 1];
        if (next !== undefined && next.trim() !== "" && !next.startsWith("|") && !NEW_BLOCK.test(next))
          out.push(`${i + 2}: ⓒ 표 바로 뒤 빈 줄 없이 붙은 문장 — 화면은 표의 행으로 그린다`);
      } else head = null;
    });
    return out;
  }
  const got = smudges(R(FILE));
  for (const p of got) bad(`${FILE} ${p}`);
  // 자기검사 — 세 판정이 살아 있고(거짓 음성 없음), 코드 · 울타리 · 새 덩어리를 실패로 읽지 않는다(거짓 양성 없음).
  const T = "| 가 | 나 |\n|---|---|\n";
  const cases = [
    ["S-Na 낫표 닫기 뒤 한글", "그 뜻은 **「처음부터 다시」**다\n", 1],
    ["S-Pa 낫표 안쪽 굵게", "그 뜻은 「**처음부터 다시**」다\n", 0],
    ["S-Pa2 코드 안의 같은 모양", "`」**다` 는 코드다\n", 0],
    ["S-Nb 코드 안 맨 세로줄로 칸 넘침", T + "| M6 | `a|b` |\n\n", 1],
    ["S-Pb 코드 안 빗금 세로줄", T + "| M6 | `a\\|b` |\n\n", 0],
    ["S-Pb2 울타리 안의 표 모양", "```\n" + T + "| 1 | 2 | 3 |\n```\n", 0],
    ["S-Nc 표에 붙은 문장", T + "| 1 | 2 |\n⛔ 붙은 문장\n", 1],
    ["S-Pc 표 뒤 빈 줄", T + "| 1 | 2 |\n\n⛔ 떨어진 문장\n", 0],
    ["S-Pc2 표 뒤 바로 HTML 주석 · 제목 · 목록", T + "| 1 | 2 |\n<!-- x -->\n" + T + "| 1 | 2 |\n## 다음\n" + T + "| 1 | 2 |\n- 목록\n", 0],
  ];
  for (const [name, text, expect] of cases) {
    const n = smudges(text).length;
    if ((n > 0 ? 1 : 0) !== expect) bad(`${name}: 자기검사가 ${n}건을 냈다 — ${expect ? "1건 이상" : "0건"}이어야 한다`);
  }
  ok(`${FILE} 화면 얼룩 모양 셋(낫표 뒤 닫는 별표 · 칸 넘침 · 표에 붙은 문장) 0건 · 자기검사 ${cases.length}건 `
    + "(⚠️ 물결 짝 · 낫표 밖 굵게 깨짐은 못 본다 — 화면 확인 몫)");
}

// ── 41. **설계서 금지 문구 · 선택지 라벨** (2026-12-08 · 사용자 결정 2-나 · 마감 기준 ④ 수리 묶음 1) ──
//
// ⛔ **검사 1(FORBIDDEN)에 넣지 않은 이유**: 검사 1 은 이 설계서를 읽지 않고, 그 정정 맥락 면제(±2줄)가
//    이 설계서 비어 있지 않은 줄의 86.1% 에서 참이다(실측 · 2026-12-08) — 넣으면 있는 척만 한다.
//    그래서 **일치한 그 문구 자리에서만** 면제한다: 그 문구가 취소선 안이거나 · 바로 뒤 **같은 마디**(마침표 ·
//    줄표 · 가운뎃점 · 칸 경계 전까지 · 30자 안)에 부정이 올 때. 한 줄에 같은 문구가 여럿이면 하나씩 따로 본다.
//    ⛔ **낫표 인용은 면제가 아니다** — 이 설계서는 강조에도 낫표를 써서 「위험 구간은 「…」다」가 통과했다(r6b 재현).
//    옛 문구를 말해야 하면 「…」로 적지 않는다처럼 부정을 붙여 쓴다.
//    ⛔ **`⛔` 와 「당시 사실」은 면제가 아니다** — 이 설계서의 원장 줄 거의 전부에 있어, 줄 단위 표식으로 면제하면
//    그 줄에 지금 위반을 끼워 넣어도 통과한다(2026-12-08 · Codex 검토 r6 가 재현).
//   ⓐ 원장 [R-ST-5] — 위험 구간을 「6 을 지난 뒤부터」로 적지 않는다.
//   ⓑ 원장 [R-ERR-11] — 본인확인 요청을 「과금되는」으로 단정하지 않는다(「과금될 수 있는」).
//   ⓒ 원장 [R-SYM-1] — 선택지 표(선택지 표시 블록 `options:start` 안의 표, 또는 머리 첫 칸이 「안」 · 「선택지」로
//      시작하는 표)의 첫 칸(라벨)에 동그라미 기호를 쓰지 않는다. 그 밖의 표 · 본문의 라벨은 못 본다.
// ⚠️ **한계**: ⓑ 는 틀린 말이 나온 것만 잡고 「써야 할 자리에 썼나」는 못 잰다. [R-ST-5] 의 「한 번 더 들 수
//    있다」로 적으라는 쪽도 재지 않는다. 같은 뜻을 다른 말로 쓴 것도 못 잡는다 — 사람과 독립 검토 몫이다.
{
  const FILE = "docs/PWA3_SHARED_API_DESIGN.md";
  const PHRASES = [
    [/6\s*을\s*지난\s*뒤부터/, "[R-ST-5] 위험 구간은 「가입 6 을 시작한 뒤부터 8 에 닿기 전까지」다"],
    [/과금되는\s*본인확인/, "[R-ERR-11] 주장하는 자리에는 「과금될 수 있는 본인확인 요청」이라 적는다"],
  ];
  const NEG41 = /아니(다|고|라)|않는다|않았다|쓰지 않|적지 않|말하지 않|금지/;
  const CIRCLED = /[①-⓿㉠-㉿]/;
  function forbidden(text) {
    const out = []; let inT = false, opt = false, inOpt = false;
    text.split("\n").forEach((l, i) => {
      for (const [re, why] of PHRASES) {
        for (const m of l.matchAll(new RegExp(re.source, "g"))) {
          const end = m.index + m[0].length;
          const clause = l.slice(end, end + 30).split(/[.—·|]/)[0];
          if (struckAt(l, m.index) || NEG41.test(clause)) continue;
          out.push(`${i + 1}: 금지 문구 「${m[0]}」 — ${why}`);
        }
      }
      if (l.includes("<!-- options:start -->")) inOpt = true;
      if (l.includes("<!-- options:end -->")) inOpt = false;
      const t = l.trimStart();
      if (!t.startsWith("|")) { inT = false; return; }
      const first = t.split(/(?<!\\)\|/)[1] || "";
      if (!inT) { inT = true; opt = inOpt || /^\s*(\*\*)?(안|선택지)/.test(first); return; }
      if (opt && !/^\|[\s:|-]+\|\s*$/.test(t) && CIRCLED.test(first))
        out.push(`${i + 1}: 선택지 라벨 「${first.trim()}」에 동그라미 기호 — [R-SYM-1] 라벨은 가·나·다 또는 A·B·C`);
    });
    return out;
  }
  for (const p of forbidden(R(FILE))) bad(`${FILE} ${p}`);
  const OT = "| 안 | 쉬운 말 |\n|---|---|\n";
  const cases41 = [
    ["F-Na 위험 구간 금지 문구", "위험 구간은 6 을 지난 뒤부터다\n", 1],
    ["F-Na2 띄어쓰기 없는 변형", "6을 지난 뒤부터 위험하다\n", 1],
    ["F-Pa 금지를 설명하는 줄", "「6 을 지난 뒤부터」로 적지 않는다\n", 0],
    ["F-Na6 낫표로 감싼 단정", "위험 구간은 「6 을 지난 뒤부터」다\n", 1],
    ["F-Na7 다음 마디의 부정은 면제 아님", "위험 구간은 6 을 지난 뒤부터다. 보통 회원은 아니다\n", 1],
    ["F-Na4 당시 사실 표식만으로는 면제 안 됨", "당시 사실: 예전 규칙을 설명한다. 현재 위험 구간은 6 을 지난 뒤부터다\n", 1],
    ["F-Na5 앞의 취소선 사본이 뒤 위반을 덮지 않음", "~~6 을 지난 뒤부터~~ · 위험 구간은 6 을 지난 뒤부터다\n", 1],
    ["F-Pa3 취소선", "~~6 을 지난 뒤부터~~\n", 0],
    ["F-Na3 ⛔ 만으로는 면제 안 됨", "⛔ 위험 구간은 6 을 지난 뒤부터다\n", 1],
    ["F-Nb 과금 단정", "과금되는 본인확인 요청을 막는다\n", 1],
    ["F-Pb 과금 가능성", "과금될 수 있는 본인확인 요청을 막는다\n", 0],
    ["F-Nc 선택지 라벨의 동그라미", OT + "| ㉠ | 하나 |\n\n", 1],
    ["F-Nc2 굵은 동그라미 숫자 라벨", OT + "| **①** | 하나 |\n\n", 1],
    ["F-Pc 선택지 아닌 표의 결정 기호", "| 기호 | 뜻 |\n|---|---|\n| ㉠ | 개인정보 |\n\n", 0],
    ["F-Pc2 라벨 밖 칸의 동그라미", OT + "| 가 | ① 먼저 한다 |\n\n", 0],
    ["F-Pc3 가나다 라벨", OT + "| **나** ⭐ | 하나 |\n\n", 0],
    ["F-Nc3 머리가 「선택지 번호」인 표", "| 선택지 번호 | 쉬운 말 |\n|---|---|\n| ㉠ | 하나 |\n\n", 1],
    ["F-Nc4 선택지 표시 블록 안의 다른 머리", "<!-- options:start -->\n| 고를 것 | 쉬운 말 |\n|---|---|\n| Ⓐ | 하나 |\n<!-- options:end -->\n", 1],
    ["F-Nc5 들여쓴 선택지 표", "  | 안 | 쉬운 말 |\n  |---|---|\n  | ㉡ | 하나 |\n\n", 1],
  ];
  for (const [name, text, expect] of cases41) {
    const n = forbidden(text).length;
    if ((n > 0 ? 1 : 0) !== expect) bad(`${name}: 자기검사가 ${n}건을 냈다 — ${expect ? "1건 이상" : "0건"}이어야 한다`);
  }
  ok(`${FILE} 금지 문구 둘 · 선택지 라벨 동그라미 0건 · 자기검사 ${cases41.length}건 `
    + "(⚠️ 「써야 할 말을 썼나」와 다른 말로 쓴 것은 못 본다 — 사람 몫)");
}

console.log(fails
  ? `test-docs: 실패 ${fails}건`
  : "test-docs: 통과 — 낡은 문구 · 죽은 § 참조 · 번호 연속성 · 선언된 개수 · 판 번호 · 필수 절 · 완료 범위 · 보유기간 단정 · 스위트 수 · 낡은 운영 상태 · 공식 단계 계약(**구조만** — CLAUDE.md §1-1 의 stage-contract 1개 · 키 7개·순서·값·현재 사실 · 비원본 문서 5개에 계약 0개 · 참조 문장 각 1개 · 「현재 판정:」 6개 문서에서 0건 · 자기 기준 선언 0건 · 자기검사 음수 N1~N21 · 정상 P1~P4. ⚠️ **문서의 한국어 의미는 재지 않는다** — 사람의 전수검토 몫이다) · 주 D1 접근 분류 등재 · 법률 자료 현재 사실 · 인수인계 현재성 · 현재 상태 구간의 낡은 drain·구현·lease·T6 서술 · drain 미구현 0건 · 정리 대상 개수 = 코드 · 2단계 결정서 현재성 · 재검증 후 현재 사실 9종 · 모순 5종 · 운영현황 실측값 · 날짜별 운영 기록 · 움직이는 해시 · Access 이후 현재형 401 · 돌연변이 개수=MUTATIONS · 배포 경계(배포=git 파생 · 미배포=현재 · self-test) · §13-6 매핑 합계=maxT · 현재 상태 블록의 배포 ID · 「로컬 완료·미배포」 현재형 0건 · timing-safe 서술=구현 · 외부 전문가 상담 해당없음 · 법률·사례 자료 현재성 · 2026-08-26 결정 보존 · 운영 개인정보 비저장 · KILLED 조건 개수=코드 · 「close=그룹 종료」 0건 · **정한 값인데 옆자리가 「미정」이라 말하는 곳 0건** · 설계서 화면 얼룩 모양 셋 0건 · 설계서 금지 문구 · 선택지 라벨 0건");
process.exit(fails ? 1 : 0);
