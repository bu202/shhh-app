// 앱 번호와 약속 파일의 지문(설계서 §4-12). **사람이 손으로 고친다** — 빌드가 만드는 웹 번호
// (`worker/build-id.js`)와 다른 성질이다. 이 파일 자신은 목록에 넣지 않는다(고리가 생긴다).
//
// 고치는 순서: 약속 파일을 고친다 → `scripts/test-app-bridge.mjs` 가 새 지문을 말하며 실패한다 →
//   `API_VERSION` 을 올리고 그 번호와 새 지문의 짝을 **맨 끝에 더한다**(옛 짝은 지우지 않는다).
// ⚠️ 서버가 아는 앱 번호는 늘 하나다(PWA3-30b). 올리면 옛 앱은 새로 받기 전까지 계정 기능을 못 쓴다.
export const API_VERSION = "2";
export const CONTRACT_FILES = Object.freeze(["worker/app-contract.js"]);
// [앱 번호, 약속 파일들을 목록 순서로 이어 붙인 글의 SHA-256(hex)]
export const CONTRACT_HISTORY = Object.freeze([
  ["1", "228bdfaf54748a6b171ad6c4622b0e029564418047a017e17c3fbd81a4e1ef68"],
  ["2", "4282acdd594509c216d82cee7de80e2c5fe7b7251109013e189f6281251b82c8"],
]);
