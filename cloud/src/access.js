// Checks the token Cloudflare Access adds to every request it lets through,
// and reads the signed-in person's email from it. Access does the login; this
// makes sure nothing reaches the app without it.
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

// The signed-in email, lower-cased, or null if the request didn't come through Access with a valid token.
export async function accessEmail(request, env) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;
  const [headerPart, payloadPart, signaturePart] = token.split(".");
  if (!signaturePart) return null;

  const header = JSON.parse(new TextDecoder().decode(b64url(headerPart)));
  const payload = JSON.parse(new TextDecoder().decode(b64url(payloadPart)));
  const teamDomain = env.ACCESS_TEAM_DOMAIN.replace(/\/$/, "");

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(env.ACCESS_AUD)) return null;
  if (payload.iss !== teamDomain) return null;
  if (!payload.exp || payload.exp * 1000 < Date.now()) return null;
  // Service tokens have no email; Askesis only lets people in.
  if (typeof payload.email !== "string" || !payload.email.includes("@")) return null;

  const jwk = (await signingKeys(teamDomain)).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, b64url(signaturePart), new TextEncoder().encode(`${headerPart}.${payloadPart}`),
  );
  return valid ? payload.email.toLowerCase() : null;
}
