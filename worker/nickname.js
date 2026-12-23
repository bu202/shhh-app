// 별명 금칙어([R-NICK-1] · 설계서 §4-14). 저장하는 자리와 같은 규칙을 시험도 부른다.
//
// 비유: 이름표를 적기 전에 창구 직원이 금지 낱말 표와 맞춰 본다. 띄어쓰기나 기호로 가려도 같은 낱말로 읽는다.
// 목록은 사용자가 고른 공개 목록이고(`PWA3-15a`) 원본과 이용 조건은 `data/korean-bad-words/` 에 그대로 있다.
// ⚠️ 목록은 언제나 늦는다 — 못 거르는 말이 남는다. 그래서 신고 경로를 함께 둔다(친구 화면 · docs/OPS_RUNBOOK.md).
import { NICKNAME_WORDS } from "./nickname-words.js";

export const NICKNAME_MAX = 20;
// 전각 · 호환 글자를 하나로 모으고, 글자와 숫자만 남기고, 소문자로 — 「시.발」 「ＳＥＸ」 가 표의 낱말과 같아진다.
export const normNickname = (s) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// ⚠️ **짧은 낱말은 별명 전체가 그 말일 때만 막는다.** 표에 「버」 「ca」 가 있어서, 안에 든 것까지 막으면
//    「버들」 「carol」 이 막힌다(실측은 PWA4_IMPLEMENTATION_PLAN.md §15).
const whole = (w) => [...w].length === 1 || /^[a-z0-9]{1,2}$/.test(w);
// 표에 걸리지만 막지 않는 말 — 스스로를 부르는 중립적인 말. 걸린 자리가 그 말 **안에 온전히** 들 때만 봐준다.
// 붙여 쓴 욕도, 그 말에 반쯤 걸쳐 만들어진 욕도 그대로 걸린다(그 말을 비우고 견주면 걸친 욕 17개가 지나간다 — 전수로 셌다).
// 「농아」 는 표에 있고, 「레즈비언」 은 표의 「레즈」 때문에 걸린다. 늘리려면 표에 실제로 걸리는지부터 잰다.
const ALLOW = /농아|레즈비언/g;
const WHOLE = new Set(NICKNAME_WORDS.filter(whole)), PART = NICKNAME_WORDS.filter((w) => !whole(w));

// 어느 낱말이 걸렸는지는 돌려주지 않는다(`PWA3-31` 가 — 걸렸다고만 말한다).
export function nicknameBlocked(name) {
  const n = normNickname(name), ok = [...n.matchAll(ALLOW)].map((m) => [m.index, m.index + m[0].length]);
  return WHOLE.has(n) || PART.some((w) => {
    for (let i = n.indexOf(w); i >= 0; i = n.indexOf(w, i + 1))
      if (!ok.some(([a, b]) => a <= i && i + w.length <= b)) return true;
    return false;
  });
}
