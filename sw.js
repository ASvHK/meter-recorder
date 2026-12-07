// キャッシュするのはアプリ本体だけ。写真はIndexedDBに保存する。
const CACHE = "meter-recorder-v0.1-1";
const PREFIX = "meter-recorder-";
const FILES = [
  "./", "./index.html", "./css/style.css", "./js/main.js",
  "./js/camera.js", "./js/storage.js", "./manifest.webmanifest",
  "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png"
];
const urls = new Set(FILES.map(path => new URL(path, self.registration.scope).href));
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)));
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  // アプリ本体だけをキャッシュから返す。撮影画像を処理しない。
  if (event.request.mode === "navigate" && url.pathname === new URL(self.registration.scope).pathname) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match("./")));
  } else if (urls.has(url.href)) {
    event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(event.request)) || fetch(event.request)));
  }
});
