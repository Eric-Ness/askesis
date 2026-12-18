// Gate G7: probe the live site from outside, without signing in.
import assert from "node:assert/strict";

const SITE = "https://askesisapp.org";
const OLD = "https://akesisapp.com";
const get = (path, init = {}) => fetch(SITE + path, { redirect: "manual", ...init });

// The login page and the files phones fetch when installing the app load without signing in.
const manifest = await get("/public/manifest.webmanifest");
assert.equal(manifest.status, 200, `manifest status ${manifest.status}`);
assert.equal((await manifest.json()).name, "Askesis");
for (const path of ["/login", "/signup", "/forgot", "/privacy", "/login.js", "/home.css", "/public/icon-192.png", "/public/shots/week.png"]) {
  assert.equal((await get(path)).status, 200, path);
}
assert.equal((await get("/public/download/Askesis.exe", { method: "HEAD" })).status, 200, "the Windows app downloads");
// Ask for one byte; the reply says how big the whole file is.
const download = await get("/public/download/Askesis.exe", { headers: { Range: "bytes=0-0" } });
const total = Number(/\/(\d+)$/.exec(download.headers.get("content-range") ?? "")?.[1] ?? (await download.arrayBuffer()).byteLength);
assert.ok(total > 5e6, `the download is the whole app (${total} bytes)`);
// Signed-out visitors get the home page.
const home = await get("/");
assert.equal(home.status, 200, `home status ${home.status}`);
assert.match(await home.text(), /href="\/signup"/, "the home page offers sign-up");
assert.match(await (await get("/login")).text(), /id="login"/, "the login page is Askesis's own");

// The device API refuses a missing or wrong key.
for (const headers of [{}, { Authorization: "Bearer ask_not_a_real_key" }]) {
  const res = await get("/api/device/notifications", { headers });
  assert.equal(res.status, 401, `device API status ${res.status}`);
  assert.equal((await res.json()).error, "unknown device key");
}

// Everything else needs a sign-in.
for (const path of ["/app.js", "/sw.js", "/index.html"]) {
  const res = await get(path);
  assert.equal(res.status, 302, `${path} status ${res.status}`);
  assert.equal(res.headers.get("location"), "/login", `${path} goes to the login page`);
}
for (const path of ["/api/state", "/api/account", "/api/admin/users"]) assert.equal((await get(path)).status, 401, path);
const forged = await get("/api/state", { headers: { Cookie: "__Host-askesis=forged", "Cf-Access-Jwt-Assertion": "a.b.c" } });
assert.equal(forged.status, 401, "a made-up session is refused");

// Sign-in requests from another site are refused, and a wrong password gets nowhere.
const post = (path, body, origin = SITE) => get(path, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) });
assert.equal((await post("/api/login", { username: "eric", password: "x" }, "https://evil.example")).status, 403);
const wrong = await post("/api/login", { username: "nobody-here", password: "not a real password" });
assert.equal(wrong.status, 400);
assert.equal(wrong.headers.get("set-cookie"), null);
// The old address sends pages to the new one, but keeps the Windows app's API and old service workers.
for (const [path, to] of [["/", `${SITE}/`], ["/login", `${SITE}/login`], ["/start?habit=Read", `${SITE}/start?habit=Read`]]) {
  const res = await fetch(OLD + path, { redirect: "manual" });
  assert.deepEqual([res.status, res.headers.get("location")], [301, to], `old ${path}`);
}
const www = await fetch("https://www.askesisapp.org/privacy", { redirect: "manual" });
assert.deepEqual([www.status, www.headers.get("location")], [301, `${SITE}/privacy`], "www goes to the bare address");
assert.equal((await fetch(`${OLD}/api/device/notifications`)).status, 401, "old address still answers Windows apps");
assert.equal((await fetch(`${OLD}/sw.js`, { redirect: "manual" })).status, 200, "old service workers can still update");
assert.equal((await fetch(`${OLD}/api/state`, { redirect: "manual" })).status, 401, "old tabs are sent to sign in");
console.log("live site verified");
