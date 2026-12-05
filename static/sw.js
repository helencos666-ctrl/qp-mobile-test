// 外壳缓存 + 数据网络优先（离线时显示上次数据）
const V = "qp-v10";
const SHELL = ["/", "/static/app.css", "/static/app.js", "/static/sim.js", "/static/trade.js", "/static/terminal.js", "/manifest.webmanifest", "/static/icons/apple-touch-icon.png", "/static/icons/icon-192.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  if (u.pathname.startsWith("/api/")) return;
  e.respondWith(
    fetch(e.request).then(r => { const cp = r.clone(); if (r.ok) caches.open(V).then(c => c.put(e.request, cp)); return r; })
      .catch(() => caches.match(e.request).then(m => m || caches.match("/")))
  );
});
