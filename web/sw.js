// Receives web push notifications from the Askesis Worker and shows them, even
// when no Askesis tab is open. Messages are built in cloud/src/push.js.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message;
  try {
    message = event.data.json();
  } catch {
    message = { title: "Askesis", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(self.registration.showNotification(message.title || "Askesis", {
    body: message.body,
    tag: message.tag,
    // A reminder replaces the earlier notification for the same habit, but still alerts.
    renotify: Boolean(message.tag),
    icon: "/public/icon-192.png",
    badge: "/public/badge-96.png",
    actions: message.actions || [],
    data: message,
  }));
});

self.addEventListener("notificationclick", (event) => {
  const message = event.notification.data || {};
  event.notification.close();

  // Skip needs no window: the request is enough. It carries the sign-in cookie like any same-site request.
  if (event.action === "skip" && message.skip) {
    event.waitUntil(fetch(message.skip, { credentials: "include", redirect: "manual" }).catch(() => {}));
    return;
  }

  const target = event.action === "start" && message.start ? message.start : message.url || "/";
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (open) {
      await open.focus();
      try {
        await open.navigate(target);
        return;
      } catch {
        // Not every browser lets a service worker steer a window; open a new one instead.
      }
    }
    await self.clients.openWindow(target);
  })());
});
