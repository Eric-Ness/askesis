// Gate G7: probe the live site from outside, without signing in.
import assert from "node:assert/strict";

const SITE = "https://akesisapp.com";
const get = (path, init = {}) => fetch(SITE + path, { redirect: "manual", ...init });

// Public files skip the sign-in (phones fetch them without cookies).
const manifest = await get("/public/manifest.webmanifest");
assert.equal(manifest.status, 200, `manifest status ${manifest.status}`);
assert.equal((await manifest.json()).name, "Askesis");
const icon = await get("/public/icon-192.png");
assert.equal(icon.status, 200);
assert.match(icon.headers.get("content-type") ?? "", /image\/png/);

// The device API skips Access too, and the Worker itself refuses a missing or wrong key.
for (const headers of [{}, { Authorization: "Bearer ask_not_a_real_key" }]) {
  const res = await get("/api/device/notifications", { headers });
  assert.equal(res.status, 401, `device API status ${res.status}`);
  assert.equal((await res.json()).error, "unknown device key", "the refusal comes from the Worker");
}

// Everything else goes to the Cloudflare login first.
for (const path of ["/", "/api/state", "/api/admin/users", "/sw.js"]) {
  const res = await get(path);
  assert.equal(res.status, 302, `${path} status ${res.status}`);
  assert.match(res.headers.get("location") ?? "", /cloudflareaccess\.com\/cdn-cgi\/access\/login/, `${path} redirects to the login`);
}
console.log("live site verified");
