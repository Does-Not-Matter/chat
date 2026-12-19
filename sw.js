const CACHE_NAME = "chat4two-v3";

// ...install, activate, and fetch handlers stay the same...

self.addEventListener("push", (event) => {
  let raw = {};
  try {
    raw = event.data ? event.data.json() : {};
  } catch (_) {
    raw = { body: event.data ? event.data.text() : "" };
  }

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
        // Only suppress if the user actively has the window focused AND visible
        const isActivelyViewing = allClients.some(
          (c) => c.focused && c.visibilityState === "visible"
        );
        if (isActivelyViewing) return;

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
