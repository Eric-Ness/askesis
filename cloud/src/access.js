// Checks the token Cloudflare Access adds to every request it lets through.
// Access does the login; this makes sure nothing reaches the app without it.
// https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/

let cachedKeys = null;
let cachedAt = 0;

const b64url = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function signingKeys(teamDomain) {
  if (cachedKeys && Date.now() - cachedAt < 3600_000) return cachedKeys;
  const res = await fetch(`${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access certs: ${res.status}`);
  cachedKeys = (await res.json()).keys;
  cachedAt = Date.now();
  return cachedKeys;
}

export async function verifyAccess(request, env) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return false;
  const [headerPart, payloadPart, signaturePart] = token.split(".");
  if (!signaturePart) return false;

  const header = JSON.parse(new TextDecoder().decode(b64url(headerPart)));
  const payload = JSON.parse(new TextDecoder().decode(b64url(payloadPart)));
  const teamDomain = env.ACCESS_TEAM_DOMAIN.replace(/\/$/, "");

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(env.ACCESS_AUD)) return false;
  if (payload.iss !== teamDomain) return false;
  if (!payload.exp || payload.exp * 1000 < Date.now()) return false;

  const jwk = (await signingKeys(teamDomain)).find((k) => k.kid === header.kid);
  if (!jwk) return false;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, b64url(signaturePart), new TextEncoder().encode(`${headerPart}.${payloadPart}`),
  );
}
