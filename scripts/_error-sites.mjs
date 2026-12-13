// **실패 답 자리를 소스에서 기계로 뽑는다** (2026-12-11 · PWA-4 묶음 3 · 테스트 전용)
//
// `worker/index.js` 의 `json(env, req, { … }, 상태)` 호출을 전부 훑어, 본문에 `error` 칸이 있는
// 자리만 `{ status, error, keys }` 로 돌려준다. 줄 번호는 싣지 않는다 — 코드가 움직여도 기준값이
// 낡지 않게 하려는 것이다.
//
// 왜 있나: 설계(PWA3 설계서 §6-3 · 명세 126 · 126b · 126d)는 「이름표 칸 하나만 더하고 문장 ·
// 숫자 · 다른 칸은 그대로」를 요구한다. 그 「그대로」를 재려면 바꾸기 전의 답을 찍어 둔 기준값
// (`scripts/fixtures/error-sites-baseline.json`)이 있어야 하고, 기준값과 지금을 **같은 추출기**로
// 뽑아야 비교가 공정하다. 묶음 5 의 「종료 지점 기준값 표」도 이것을 다시 쓴다.
//
// ⚠️ 문자열 · 괄호 짝만 따지는 작은 추출기다. 템플릿 문자열 안에 백틱을 또 넣는 식의 코드는
//    잘못 읽을 수 있다 — 그런 자리가 생기면 기준값 비교가 먼저 깨져 드러난다.
export function extractErrorSites(src) {
  const out = [];
  const re = /json\(env, req, \{/g;
  let m;
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length - 1;          // 여는 `{`
    let i = start + 1, depth = 1, q = null;
    for (; i < src.length && depth; i++) {
      const c = src[i];
      if (q) { if (c === "\\") i++; else if (c === q) q = null; continue; }
      if (c === '"' || c === "'" || c === "`") q = c;
      else if ("{[(".includes(c)) depth++;
      else if ("}])".includes(c)) depth--;
    }
    const inner = src.slice(start + 1, i - 1);
    const st = src.slice(i).match(/^\s*,\s*([^,)\s]+)/);
    const parts = topLevelSplit(inner);
    const keys = [];
    let error = null;
    for (const p of parts) {
      if (p.startsWith("...")) { keys.push(p); continue; }
      const k = p.match(/^([A-Za-z_$][\w$]*)\s*(?::([\s\S]*))?$/);
      if (!k) { keys.push("?" + p); continue; }
      keys.push(k[1]);
      if (k[1] === "error") error = (k[2] ?? k[1]).trim();
    }
    if (error !== null) out.push({ status: st ? st[1] : "200", error, keys: keys.sort() });
  }
  return out;
}

function topLevelSplit(s) {
  const parts = [];
  let depth = 0, q = null, cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === "\\") cur += s[++i]; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") q = c;
    else if ("{[(".includes(c)) depth++;
    else if ("}])".includes(c)) depth--;
    else if (c === "," && depth === 0) { if (cur.trim()) parts.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

// 비교용 열쇠 — 같은 답이 여러 자리에 있으면 개수까지 맞아야 한다(다중집합).
export const siteKey = (s) => `${s.status}|${s.error}|${s.keys.join(",")}`;
