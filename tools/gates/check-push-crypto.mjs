// Gate G3: encrypt with the Worker's WebCrypto code (cloud/src/push.js), then
// decrypt and verify with Node's separate node:crypto API, following RFC 8291,
// RFC 8188 and RFC 8292 step by step. If either side drifts from the RFCs, the
// two won't agree.
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { b64urlDecode, b64urlEncode, encryptPayload, vapidToken } from "../../cloud/src/push.js";

// A pretend browser: its own key pair and auth secret, as a real subscription has.
const browser = createECDH("prime256v1");
browser.generateKeys();
const uaPublic = browser.getPublicKey();
const authSecret = randomBytes(16);

for (const message of ["{}", JSON.stringify({ title: "Time for Read", body: "Just 20 minutes. ✓ é 日本" }), "x".repeat(3000)]) {
  const body = Buffer.from(await encryptPayload(new TextEncoder().encode(message), b64urlEncode(uaPublic), b64urlEncode(authSecret)));

  // RFC 8188 header: salt(16) | record size(4) | key id length(1) | key id (the server's public key).
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  const idLength = body[20];
  const asPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);
  assert.equal(idLength, 65, "key id is an uncompressed P-256 point");
  assert.ok(recordSize >= ciphertext.length, "one record holds the whole message");

  // RFC 8291 key derivation, done independently.
  const shared = browser.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  assert.equal(plain[plain.length - 1], 2, "ends with the last-record delimiter");
  assert.equal(plain.subarray(0, plain.length - 1).toString("utf8"), message, "decrypts to the original message");
}

// Negative control: a different browser's auth secret must fail to decrypt.
{
  const body = Buffer.from(await encryptPayload(new TextEncoder().encode("secret"), b64urlEncode(uaPublic), b64urlEncode(authSecret)));
  const asPublic = body.subarray(21, 86);
  const wrongIkm = hkdfSync("sha256", browser.computeSecret(asPublic), randomBytes(16),
    Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  const salt = body.subarray(0, 16);
  const cek = Buffer.from(hkdfSync("sha256", wrongIkm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", wrongIkm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const ciphertext = body.subarray(86);
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  assert.throws(() => Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]),
    "wrong auth secret must not decrypt");
}

// VAPID: sign with the Worker's code, verify with node:crypto.
const vapid = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const privateJwk = await crypto.subtle.exportKey("jwk", vapid.privateKey);
const publicJwk = await crypto.subtle.exportKey("jwk", vapid.publicKey);
const endpoint = "https://fcm.googleapis.com/fcm/send/abc123";
const token = await vapidToken(endpoint, privateJwk, "https://askesisapp.org");
const [header, claims, signature] = token.split(".");
const decoded = JSON.parse(Buffer.from(b64urlDecode(claims)).toString());
assert.equal(JSON.parse(Buffer.from(b64urlDecode(header)).toString()).alg, "ES256");
assert.equal(decoded.aud, "https://fcm.googleapis.com", "audience is the push service's origin");
assert.equal(decoded.sub, "https://askesisapp.org");
assert.ok(decoded.exp > Date.now() / 1000 && decoded.exp <= Date.now() / 1000 + 24 * 3600, "expires within 24 hours");
const publicKey = createPublicKey({ key: publicJwk, format: "jwk" });
assert.ok(verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(b64urlDecode(signature))),
  "signature verifies");
assert.ok(!verify("sha256", Buffer.from(`${header}.${claims}x`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(b64urlDecode(signature))),
  "a changed token fails verification");

console.log("push crypto verified");
