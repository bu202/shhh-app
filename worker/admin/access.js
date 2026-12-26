// 운영자 신원 확인 — Cloudflare Access 가 붙인 증명서(JWT)를 **요청마다** 다시 검증한다(ADM-4d ①).
// 문지기를 지났다는 것만으로는 「누가」가 남지 않고, 문지기를 비껴 온 요청도 여기서 걸린다.
// ⛔ 설정이 없거나 틀리면 닫힌다. ⛔ 거절 이유는 밖으로 내보내지 않는다 — 결과는 이름 또는 null 이다.
const TEAM = /^[a-z0-9-]+\.cloudflareaccess\.com$/;
const AUD = /^[0-9a-f]{64}$/;
const SKEW = 60;                 // 초 — 시계 어긋남 여유
const KEYS_TTL = 3600e3, KEYS_RETRY = 60e3;
const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (s) => JSON.parse(new TextDecoder().decode(b64u(s)));

export const accessConfigured = (env) => TEAM.test(env.ACCESS_TEAM_DOMAIN || "") && AUD.test(env.ACCESS_AUD || "");

async function fetchKeys(team) {
  const r = await fetch(`https://${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error("access certs");
  return (await r.json()).keys;
}

let cache = { team: "", at: 0, keys: [] };
async function keyFor(team, kid, now, load) {
  const find = () => cache.team === team && cache.keys.find((k) => k.kid === kid);
  // 모르는 kid 가 와도 1분에 한 번만 다시 받는다 — 지어낸 kid 를 쏟아부어 바깥 요청을 늘리지 못하게.
  const age = cache.team === team ? now - cache.at : Infinity;
  if (age > KEYS_TTL || (!find() && age > KEYS_RETRY)) cache = { team, at: now, keys: await load(team) };
  return find();
}

// 조치 화면(`/act/*`)은 문지기에 **따로 세운 규칙**의 증명서만 받고, 그것도 갓 나온 것이어야 한다(설계서 §4-13).
// 두 규칙의 표시가 같으면 「다시 확인」이 없는 것이므로 닫는다.
export const STEPUP_MAX_AGE = 600;   // 초
const stepupConfigured = (env) => AUD.test(env.ACCESS_STEPUP_AUD || "") && env.ACCESS_STEPUP_AUD !== env.ACCESS_AUD;

export async function operatorOf(request, env, { now = Date.now(), load = fetchKeys, stepup = false } = {}) {
  if (!accessConfigured(env) || (stepup && !stepupConfigured(env))) return null;
  try {
    const [h, p, sig, extra] = (request.headers.get("Cf-Access-Jwt-Assertion") || "").split(".");
    if (!sig || extra !== undefined) return null;
    const head = json(h);
    if (head.alg !== "RS256" || typeof head.kid !== "string") return null;
    const jwk = await keyFor(env.ACCESS_TEAM_DOMAIN, head.kid, now, load);
    if (!jwk) return null;
    const alg = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, alg, false, ["verify"]);
    if (!await crypto.subtle.verify(alg, key, b64u(sig), new TextEncoder().encode(`${h}.${p}`))) return null;
    const c = json(p), s = now / 1000;
    if (c.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
    if (!Array.isArray(c.aud) || !c.aud.includes(stepup ? env.ACCESS_STEPUP_AUD : env.ACCESS_AUD)) return null;
    if (!Number.isFinite(c.exp) || c.exp <= s - SKEW) return null;
    if (!Number.isFinite(c.iat) || c.iat > s + SKEW) return null;
    if (stepup && c.iat < s - STEPUP_MAX_AGE) return null;
    if (c.nbf !== undefined && !(Number.isFinite(c.nbf) && c.nbf <= s + SKEW)) return null;
    // 사람만 들인다. 기계용 표(service token)에는 email 이 없다.
    return typeof c.email === "string" && c.email.includes("@") ? c.email : null;
  } catch { return null; }
}
