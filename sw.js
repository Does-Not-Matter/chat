const CACHE_NAME = "chat4two-v2";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

// Always fetch newest HTML/CSS/JS from network, bypassing Chrome's disk cache
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  if (event.request.cache === "only-if-cached" && event.request.mode !== "same-origin") return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request.url, { cache: "no-store" })
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});

// Native Web Push listener (fast cold wake, no Firebase SDK boot overhead)
self.addEventListener("push", (event) => {
  let raw = {};
  try {
    raw = event.data ? event.data.json() : {};
  } catch (_) {
    raw = { body: event.data ? event.data.text() : "" };
  }

  // FCM v1 wraps custom fields inside raw.data
  const data = raw.data || raw;
  const title = data.title || "New Message";
  const body = data.body || "";
  const url = data.url || "./";
  const tag = data.tag || "chat4two-msg";
  const timestamp = Number(data.sentAt) || Date.now();

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((allClients) => {
        // Skip notification if the user already has the chat open and visible
        const isVisible = allClients.some(
          (c) => c.visibilityState === "visible" || c.focused
        );
        if (isVisible) return;

        // Return the promise so Android keeps the worker alive until the alert displays
        return self.registration.showNotification(title, {
          body,
          icon: "./icon-192.png",
          badge: "./icon-192.png",
          tag,
          renotify: true,
          timestamp,
          data: { url }
        });
      })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || "./", self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if ("focus" in client) return client.focus();
        }
        if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
      })
  );
});
