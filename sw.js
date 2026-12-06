import { APP_USER_AGENT } from './js/config.js';

const CACHE_NAME = 'weather-pwa-v19';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './css/app.css',
  './css/tailwind.css',
  './vendor/fonts/fonts.css',
  './vendor/fonts/inter-latin-300-normal.woff2',
  './vendor/fonts/inter-latin-400-normal.woff2',
  './vendor/fonts/inter-latin-500-normal.woff2',
  './vendor/fonts/space-grotesk-latin-500-normal.woff2',
  './vendor/fonts/space-grotesk-latin-600-normal.woff2',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/images/layers.png',
  './vendor/leaflet/images/layers-2x.png',
  './vendor/leaflet/images/marker-icon.png',
  './vendor/leaflet/images/marker-icon-2x.png',
  './vendor/leaflet/images/marker-shadow.png',
  './vendor/fontawesome/css/all.min.css',
  './vendor/fontawesome/webfonts/fa-solid-900.woff2',
  './js/app.js',
  './js/alerts.js',
  './js/conditions.js',
  './js/config.js',
  './js/favorites.js',
  './js/format.js',
  './js/geocode.js',
  './js/net.js',
  './js/nws.js',
  './js/pwa.js',
  './js/radar.js',
  './js/state.js',
  './js/ui.js',
  './js/weather.js'
];

const DB_NAME = 'weather-sw';
const DB_STORE = 'kv';
const SEEN_ALERT_LIMIT = 300;

let storedLocation = null;
const seenAlertIds = new Set();

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbGet(key) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readonly');
    const req = tx.objectStore(DB_STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

function idbSet(key, value) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

let readyPromise = null;
function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const location = await idbGet('location');
      if (location && Number.isFinite(location.lat) && Number.isFinite(location.lon)) {
        storedLocation = { lat: location.lat, lon: location.lon };
      }
      const ids = await idbGet('seenAlertIds');
      if (Array.isArray(ids)) {
        ids.filter(Boolean).forEach(id => seenAlertIds.add(id));
      }
    })().catch(() => {});
  }
  return readyPromise;
}

function rememberAlertId(id) {
  seenAlertIds.add(id);
  const trimmed = [...seenAlertIds].slice(-SEEN_ALERT_LIMIT);
  seenAlertIds.clear();
  trimmed.forEach(item => seenAlertIds.add(item));
  return idbSet('seenAlertIds', trimmed).catch(() => {});
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(
      APP_SHELL.map(url => new Request(new URL(url, self.location.href), { cache: 'reload' }))
    ))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map(key => (key !== CACHE_NAME ? caches.delete(key) : Promise.resolve())));
    await ensureReady();
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  const data = event.data || {};
  if (data.type === 'SET_LOCATION' && Number.isFinite(data.lat) && Number.isFinite(data.lon)) {
    storedLocation = { lat: data.lat, lon: data.lon };
    idbSet('location', storedLocation).catch(() => {});
  }
});

self.addEventListener('periodicsync', event => {
  if (event.tag === 'weather-alerts') {
    event.waitUntil(checkBackgroundAlerts());
  }
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of allClients) {
      if ('focus' in client) {
        await client.focus();
        return;
      }
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow('./');
    }
  })());
});

function isCodeAsset(url) {
  return url.pathname.endsWith('.js') || url.pathname.endsWith('.css');
}

function isNwsProxyPath(url) {
  return url.pathname === '/nws' || url.pathname.startsWith('/nws/');
}

async function networkFirst(request) {
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response && response.ok && response.type === 'basic') {
      const copy = response.clone();
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, copy);
    }
    return response;
  } catch {
    return (await caches.match(request)) || caches.match('./index.html');
  }
}

async function checkBackgroundAlerts() {
  await ensureReady();
  if (!storedLocation) return;
  try {
    const alertPath = `/alerts/active?point=${storedLocation.lat},${storedLocation.lon}`;
    const headers = { 'User-Agent': APP_USER_AGENT, Accept: 'application/geo+json' };
    let res = await fetch(`/nws${alertPath}`, { headers });
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const proxied = res.headers.get('x-weather-nws-proxy') === '1';
    if (!proxied && (res.status === 404 || type.includes('text/html'))) {
      res = await fetch(`https://api.weather.gov${alertPath}`, { headers });
    }
    if (!res.ok) return;
    const data = await res.json();
    const features = data.features || [];
    for (const feature of features) {
      const id = feature.id || feature.properties?.id || feature.properties?.event;
      if (!id || seenAlertIds.has(id)) continue;
      await rememberAlertId(id);
      const props = feature.properties || {};
      await self.registration.showNotification(props.event || 'Weather Alert', {
        body: props.headline || props.description || 'Open the weather app for details.',
        icon: './icon-192.png',
        badge: './icon-192.png',
        tag: id
      });
    }
  } catch {
    // ignore background failures
  }
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const reqUrl = new URL(event.request.url);
  const isSameOrigin = reqUrl.origin === self.location.origin;
  if (!isSameOrigin) return;
  if (isNwsProxyPath(reqUrl)) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' }).then(response => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put('./index.html', copy));
        }
        return response;
      }).catch(() => caches.match('./index.html'))
    );
    return;
  }

  if (isCodeAsset(reqUrl)) {
    event.respondWith(networkFirst(event.request));
    return;
  }

  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(response => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
      }).catch(() => caches.match('./index.html'));
    })
  );
});
