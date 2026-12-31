// service-worker.js — офлайн-кэш «оболочки приложения».
// При обновлении кода увеличивайте CACHE_VERSION, чтобы обновить кэш.

const CACHE_VERSION = 'fintracker-v208';
// Текст напоминания «Копить вместе» (приложение кладёт его сюда на своём
// языке; сервер присылает пустой push и текста не знает).
const NOTIFY_CACHE = 'fintracker-notify';
const NOTIFY_URL = './__notify.json';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './manifest.ru.webmanifest',
  './manifest.en.webmanifest',
  './manifest.it.webmanifest',
  './manifest.id.webmanifest',
  './manifest.es.webmanifest',
  './manifest.ar.webmanifest',
  './manifest.fr.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/db.js',
  './js/i18n.js',
  './js/format.js',
  './js/models.js',
  './js/store.js',
  './js/dom.js',
  './js/icons.js',
  './js/charts.js',
  './js/keypad.js',
  './js/onboarding.js',
  './js/rates.js',
  './js/views/transactions.js',
  './js/views/recurring.js',
  './js/views/cards.js',
  './js/together.js',
  './js/views/analytics.js',
  './js/views/forecast.js',
  './js/views/planning.js',
  './js/views/budgets.js',
  './js/views/settings.js',
  './js/views/search.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/ui-icons.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      // {cache:'reload'} — тянем свежие файлы в обход HTTP-кэша браузера,
      // иначе в новый кэш мог попасть старый JS (и версия «зависала»).
      .then((cache) => Promise.all(APP_SHELL.map((url) =>
        fetch(new Request(url, { cache: 'reload' }))
          .then((res) => (res && res.ok ? cache.put(url, res) : null))
          .catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION && k !== NOTIFY_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Код приложения (навигация + html/js/css/manifest) — «сеть в приоритете»:
  // когда есть интернет, всегда берём свежую версию (иначе версия «зависала»
  // на старом кэше); офлайн — из кэша, для навигации фолбэк на index.html.
  const isCode = req.mode === 'navigate' || /\.(?:html|js|css|webmanifest)$/.test(url.pathname);
  if (isCode) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, clone));
        }
        return res;
      }).catch(() => caches.match(req).then((r) => r || caches.match('./index.html')))
    );
    return;
  }

  // Остальное (иконки/картинки): cache-first с дозаписью в кэш.
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, clone));
        }
        return res;
      }).catch(() => cached);
    })
  );
});

// Push-напоминание (например: «Приглашение копить вместе уже можно принять»).
self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let msg = { title: 'Финансы', body: '' };
    try {
      const r = await (await caches.open(NOTIFY_CACHE)).match(NOTIFY_URL);
      if (r) msg = { ...msg, ...(await r.json()) };
    } catch { /* текст по умолчанию */ }
    await self.registration.showNotification(msg.title, {
      body: msg.body, icon: './icons/icon-192.png', badge: './icons/icon-192.png', tag: 'together', data: { url: './#planning' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) { c.postMessage({ type: 'open-planning' }); return c.focus(); } }
    return self.clients.openWindow((event.notification.data && event.notification.data.url) || './');
  })());
});
