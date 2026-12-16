/* Lifeboat service worker: web-push alerts with a deep link into the app. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let a = {};
  try {
    a = event.data ? event.data.json() : {};
  } catch {
    a = { title: "Lifeboat", body: event.data ? event.data.text() : "" };
  }
  const danger = a.kind === "frozen" || a.kind === "recovery_proposed" || a.kind === "admin_proposed";
  event.waitUntil(
    self.registration.showNotification(a.title || "Lifeboat", {
      body: a.body || "",
      tag: a.tag,
      renotify: true,
      requireInteraction: danger,
      icon: "/favicon.svg",
      badge: "/favicon.svg",
      data: { url: a.url || "/app" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/app", self.location.origin);
  // Deep links point at the app's own origin (the backend's APP_URL), so open them as given.
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if (c.url.startsWith(self.location.origin) && "focus" in c) return c.navigate(url.href).then((w) => (w || c).focus());
      return self.clients.openWindow(url.href);
    }),
  );
});
