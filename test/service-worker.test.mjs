import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('service worker updates a stale app shell and still serves it offline', async () => {
  const base = 'https://example.com/weather/sw.js';
  const listeners = {};
  const stored = new Map();
  let offline = false;
  const fetchMock = async (request, options = {}) => {
    if (offline) throw new Error('offline');
    const cacheMode = options.cache || request.cache;
    return new Response(cacheMode === 'reload' || cacheMode === 'no-cache' ? 'fresh' : 'stale');
  };
  const cache = {
    async addAll(requests) {
      for (const request of requests) stored.set(request.url, await fetchMock(request));
    },
    async put(key, response) {
      stored.set(new URL(typeof key === 'string' ? key : key.url, base).href, response);
    }
  };
  const caches = {
    open: async () => cache,
    match: async key => stored.get(new URL(typeof key === 'string' ? key : key.url, base).href)?.clone()
  };
  const self = {
    location: new URL(base),
    addEventListener: (name, listener) => { listeners[name] = listener; },
    skipWaiting() {}
  };
  const code = readFileSync(new URL('../sw.js', import.meta.url), 'utf8').replace(/^import[^\n]*\n/, '');
  runInNewContext(code, { self, caches, fetch: fetchMock, Request, URL, APP_USER_AGENT: 'test' });

  let install;
  listeners.install({ waitUntil: promise => { install = promise; } });
  await install;
  assert.equal(await (await caches.match('./index.html')).text(), 'fresh');

  const request = { method: 'GET', url: 'https://example.com/weather/', mode: 'navigate' };
  let navigation;
  listeners.fetch({ request, respondWith: promise => { navigation = promise; } });
  assert.equal(await (await navigation).text(), 'fresh');

  let script;
  listeners.fetch({
    request: { method: 'GET', url: 'https://example.com/weather/js/app.js', mode: 'same-origin' },
    respondWith: promise => { script = promise; }
  });
  assert.equal(await (await script).text(), 'fresh');

  offline = true;
  listeners.fetch({ request, respondWith: promise => { navigation = promise; } });
  assert.equal(await (await navigation).text(), 'fresh');
});
