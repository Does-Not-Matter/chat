importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyBzABYwXXnnRXejpLxnKkSrKd-cS3uAERY",
  authDomain: "chat4two-1e7cc.firebaseapp.com",
  databaseURL: "https://chat4two-1e7cc-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "chat4two-1e7cc",
  storageBucket: "chat4two-1e7cc.firebasestorage.app",
  messagingSenderId: "265330573704",
  appId: "1:265330573704:web:6df3b692c2c33a9dfefa3d"
});

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(clients.claim()));

const messaging = firebase.messaging();

messaging.onBackgroundMessage(async (payload) => {
  const allClients = await clients.matchAll({ type: "window", includeUncontrolled: true });
  const isFocused = allClients.some((c) => c.focused);
  if (isFocused) return;

  const { title, body, url } = payload.data || {};
  self.registration.showNotification(title || "New Message", {
    body: body || "",
    icon: "./icon-192.png",
    badge: "./icon-192.png",
    tag: "chat4two-msg",
    renotify: true,
    data: { url: url || "./" }
  });
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ("focus" in client) return client.focus();
      }
      if (clients.openWindow) return clients.openWindow("./");
    })
  );
});
