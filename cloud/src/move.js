// Askesis moved from akesisapp.com (a misspelling) to askesisapp.org. The old address keeps only what
// installed copies depend on, and sends everything else to the same page at the new one.

// What to do with a request to an old address: "device" (Windows apps keep their saved address), "asset"
// (old service workers keep showing notifications until each device is set up again), "signed-out"
// (old open tabs are told to sign in, which takes them to the new address), or a URL to redirect to.
export function oldAddress(url, appOrigin) {
  if (url.pathname.startsWith("/api/device/")) return "device";
  if (url.pathname === "/sw.js" || url.pathname.startsWith("/public/")) return "asset";
  if (url.pathname.startsWith("/api/")) return "signed-out";
  return new URL(url.pathname + url.search, appOrigin).toString();
}

// Which kind of device a push subscription's label names: "iPhone" from "iPhone (home screen app)",
// "Mac" from "Mac, Safari". Used to retire a device's old-address subscription once it's set up again.
export const deviceKind = (label) => (typeof label === "string" ? label.split(/[,(]/)[0].trim() : "");
