// 금칙어 원본(data/korean-bad-words/) → worker/nickname-words.js. `node scripts/build-nickname-words.mjs`
// 원본은 손대지 않는다 — 출처 https://github.com/doublems/korean-bad-words 커밋 96d6ce489b64fcf258cd4c25b9a1b3a62b0f5558.
// 만든 파일이 원본과 맞는지는 scripts/test-nickname.mjs 가 이 함수를 다시 돌려 대조한다.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const at = (p) => new URL("../" + p, import.meta.url);
export const TARGET = at("worker/nickname-words.js");
export function render(norm) {
  const raw = readFileSync(at("data/korean-bad-words/korean-bad-words.md"), "utf8");
  const words = [...new Set(raw.split(/\r?\n/).map(norm).filter(Boolean))].sort();
  return "// 자동 생성 — `node scripts/build-nickname-words.mjs` 가 쓴다. 손으로 고치지 않는다.\n"
    + "// 원본과 이용 조건(MIT · Copyright (c) 2019 Doublem.org): data/korean-bad-words/\n"
    + "export const NICKNAME_WORDS = " + JSON.stringify(words) + ";\n";
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  // 규칙(normNickname)이 이 생성물을 불러오므로, 처음 만들 때를 위해 빈 목록이라도 먼저 둔다.
  try { readFileSync(TARGET); } catch { writeFileSync(TARGET, "export const NICKNAME_WORDS = [];\n"); }
  const { normNickname } = await import("../worker/nickname.js");
  writeFileSync(TARGET, render(normNickname));
  console.log("wrote worker/nickname-words.js");
}
