// Makes a new VAPID key pair for web push. Run from the cloud/ folder:
//   node ../tools/make_vapid_keys.mjs
// The private key goes straight into the Worker's secrets through `wrangler secret put`
// and is never printed or written to disk. The public key is printed for wrangler.jsonc.
// Making a new pair turns off notifications on every device until they're turned on again.
import { spawnSync } from "node:child_process";

const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const privateJwk = await crypto.subtle.exportKey("jwk", keys.privateKey);
const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
const publicKey = Buffer.from(publicRaw).toString("base64url");

const result = spawnSync("npx", ["wrangler", "secret", "put", "VAPID_PRIVATE_KEY"], {
  input: JSON.stringify(privateJwk),
  stdio: ["pipe", "inherit", "inherit"],
  shell: process.platform === "win32",
});
if (result.status !== 0) {
  console.error("wrangler secret put failed; nothing changed.");
  process.exit(1);
}
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
