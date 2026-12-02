// Web push: notifications sent from the Worker straight to browsers and phones.
//
// Each message is encrypted for the receiving browser (RFC 8291, "aes128gcm"
// content encoding from RFC 8188) and the request is signed with the app's
// VAPID key (RFC 8292), so push services know it came from Askesis.

import { minutesFor } from "./core.js";

const enc = new TextEncoder();

export const b64urlEncode = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const b64urlDecode = (text) => {
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4)), (c) => c.charCodeAt(0));
};

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

// Encrypts `payload` (bytes) for a subscription's keys. Returns the full request body.
export async function encryptPayload(payload, p256dh, auth, { salt = crypto.getRandomValues(new Uint8Array(16)) } = {}) {
  const uaPublic = b64urlDecode(p256dh);
  const authSecret = b64urlDecode(auth);

  const serverKeys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", serverKeys.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, serverKeys.privateKey, 256));

  const ikm = await hkdf(authSecret, shared, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);

  // One record holding the whole message, ended by the 0x02 "last record" delimiter.
  const plaintext = concat(payload, new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, plaintext));

  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096);
  return concat(salt, recordSize, new Uint8Array([asPublic.length]), asPublic, ciphertext);
}

// A VAPID token for one push service, valid for 12 hours.
export async function vapidToken(endpoint, privateJwk, subject) {
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64urlEncode(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: subject,
  })));
  const key = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  // WebCrypto returns the raw r||s signature that ES256 JWTs use.
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${header}.${claims}`));
  return `${header}.${claims}.${b64urlEncode(signature)}`;
}

// Sends one message. Returns "sent", "gone" (the browser unsubscribed; delete it) or "failed".
export async function sendPush(env, subscription, message) {
  const body = await encryptPayload(enc.encode(JSON.stringify(message)), subscription.p256dh, subscription.auth);
  const token = await vapidToken(subscription.endpoint, JSON.parse(env.VAPID_PRIVATE_KEY), env.VAPID_SUBJECT);
  const res = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: `vapid t=${token}, k=${env.VAPID_PUBLIC_KEY}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      // Matches the tray app: a nudge more than 10 minutes late isn't worth showing.
      TTL: "600",
      Urgency: "high",
    },
    body,
  });
  if (res.status === 404 || res.status === 410) return "gone";
  return res.ok ? "sent" : "failed";
}

// The words and buttons for a notification, shared with the Windows tray app's wording.
export function notificationFor(event, settings, origin) {
  const link = (action, habit) => `${origin}/${action}?habit=${encodeURIComponent(habit)}`;
  const tag = (habit) => `askesis-${habit}`;
  if (event.kind === "test") {
    return { title: "Askesis test", body: "Notifications are working on this device.", tag: "askesis-test", url: `${origin}/` };
  }
  if (event.kind === "finished") {
    const upcoming = event.next;
    if (upcoming) {
      return {
        title: `${event.habit} done ✓`,
        body: `Next up: ${upcoming}, ${minutesFor(settings, upcoming)} minutes.`,
        tag: tag(upcoming),
        url: `${origin}/`,
        start: link("start", upcoming),
        skip: link("skip", upcoming),
        actions: [{ action: "start", title: `Start ${upcoming}` }, { action: "skip", title: "Skip" }],
      };
    }
    const inBlock = settings.block.some((item) => item.habit === event.habit);
    return { title: `${event.habit} done ✓`, body: inBlock ? "That's the block finished." : "Checked off for today.", tag: tag(event.habit), url: `${origin}/` };
  }
  const minutes = minutesFor(settings, event.habit);
  return {
    title: event.reminder === 0 ? `Time for ${event.habit}` : `Still time for ${event.habit}`,
    body: `Just ${minutes} minutes. Start the timer and it counts.`,
    tag: tag(event.habit),
    url: `${origin}/`,
    start: link("start", event.habit),
    skip: link("skip", event.habit),
    actions: [{ action: "start", title: `Start ${minutes} min` }, { action: "skip", title: "Skip today" }],
  };
}
