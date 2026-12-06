import './dom-shim.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { dismissAlert, fetchActiveAlerts, presentAlerts, updateAlertStatus } from '../js/alerts.js';
import { getMinutelyPrecipCondition } from '../js/conditions.js';
import { STALE_DATA_MS } from '../js/config.js';
import { bindSearchAutocomplete } from '../js/geocode.js';
import { resetNwsProxyForTests } from '../js/net.js';
import { fetchOpenMeteoExtras } from '../js/nws.js';
import { state } from '../js/state.js';
import {
  formatPrecipitationChance,
  showForecastDetails,
  updateDailyForecast,
  updateDataStatus,
  updateHourlyForecast
} from '../js/ui.js';

class Element {
  constructor() {
    this.children = [];
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this.hidden = false;
    const classes = new Set();
    this.classList = {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name),
      toggle(name, force = !classes.has(name)) {
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      }
    };
  }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  querySelectorAll() { return []; }
  addEventListener(name, callback) { this[name] = callback; }
  focus() {}
  remove() {}
}

const elements = new Map();
globalThis.document = {
  getElementById: id => elements.get(id) || null,
  createElement: () => new Element(),
  createTextNode: text => text,
  addEventListener() {}
};
globalThis.window = {};
globalThis.HTMLElement = Element;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });

function setup(...ids) {
  elements.clear();
  ids.forEach(id => elements.set(id, new Element()));
}

afterEach(() => {
  resetNwsProxyForTests();
  state.currentAlerts = [];
  state.alertStatus = null;
  state.dismissedAlertIds = new Set();
  state.weatherRefreshFailed = false;
  navigator.onLine = true;
});

test('alert retrieval distinguishes empty results from HTTP and malformed responses', async () => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    globalThis.fetch = async () => new Response('{"features":[]}', { headers: { 'x-weather-nws-proxy': '1' } });
    assert.deepEqual(await fetchActiveAlerts(40, -85), []);
    globalThis.fetch = async () => new Response('{}', { status: 503, headers: { 'x-weather-nws-proxy': '1' } });
    assert.equal(await fetchActiveAlerts(40, -85), null);
    globalThis.fetch = async () => new Response('{}', { headers: { 'x-weather-nws-proxy': '1' } });
    assert.equal(await fetchActiveAlerts(40, -85), null);
    globalThis.fetch = async () => { throw new Error('offline'); };
    assert.equal(await fetchActiveAlerts(40, -85), null);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

test('alert cards expose all alerts and accessible safety guidance; failed or stale checks are explicit', () => {
  setup('alerts-section', 'alerts-list', 'alerts-status', 'main-alert-strip', 'main-alert-strip-text');
  const checkedAt = Date.now();
  const alerts = Array.from({ length: 4 }, (_, i) => ({
    id: `alert-${i}`, properties: { event: 'Tornado Warning', severity: 'Severe', instruction: 'Take shelter now.' }
  }));
  presentAlerts(alerts, { status: 'ok', checkedAt });
  assert.equal(elements.get('alerts-list').children.length, 4);
  assert.match(elements.get('alerts-status').textContent, /4 active alerts/);
  const card = elements.get('alerts-list').children[0];
  const toggle = card.children[3];
  const details = card.children[4];
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.equal(toggle.attributes['aria-controls'], 'alert-detail-0');
  assert.equal(details.hidden, true);
  toggle.click();
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.match(toggle.children[0].textContent, /^Hide/);
  assert.equal(details.hidden, false);
  const guidance = details.children[0].children[0];
  assert.equal(guidance.children[0].textContent, 'Safety instructions');
  assert.equal(guidance.children[1].textContent, 'Take shelter now.');
  presentAlerts([], { status: 'unavailable' });
  assert.match(elements.get('alerts-status').textContent, /unavailable/i);
  presentAlerts([], { status: 'ok', checkedAt: checkedAt - 21 * 60000 });
  assert.match(elements.get('alerts-status').textContent, /may be outdated/);
});

test('alert cards and alert status have separate visibility for empty, failed, stale and active checks', () => {
  setup('alerts-section', 'alerts-list', 'alerts-status', 'main-alert-strip', 'main-alert-strip-text');
  const checkedAt = Date.now();
  const section = elements.get('alerts-section');
  const status = elements.get('alerts-status');

  presentAlerts([], { status: 'ok', checkedAt });
  assert.equal(section.classList.contains('hidden'), true);
  assert.equal(status.classList.contains('hidden'), true);

  presentAlerts([], { status: 'unavailable' });
  assert.equal(section.classList.contains('hidden'), true);
  assert.equal(status.classList.contains('hidden'), false);
  assert.match(status.textContent, /unavailable/i);

  presentAlerts([], { status: 'ok' });
  assert.equal(section.classList.contains('hidden'), true);
  assert.equal(status.classList.contains('hidden'), false);
  assert.match(status.textContent, /unavailable/i);

  presentAlerts([], { status: 'ok', checkedAt });
  updateAlertStatus(checkedAt + STALE_DATA_MS);
  assert.equal(section.classList.contains('hidden'), true);
  assert.equal(status.classList.contains('hidden'), false);
  assert.match(status.textContent, /may be outdated/);

  navigator.onLine = false;
  updateAlertStatus(checkedAt);
  assert.equal(section.classList.contains('hidden'), true);
  assert.equal(status.classList.contains('hidden'), false);
  assert.match(status.textContent, /may be outdated/);

  navigator.onLine = true;
  state.weatherRefreshFailed = true;
  updateAlertStatus(checkedAt);
  assert.equal(section.classList.contains('hidden'), true);
  assert.equal(status.classList.contains('hidden'), false);
  assert.match(status.textContent, /may be outdated/);

  state.weatherRefreshFailed = false;
  updateAlertStatus(checkedAt);
  assert.equal(section.classList.contains('hidden'), true);
  assert.equal(status.classList.contains('hidden'), true);

  const alert = { id: 'active-alert', properties: { event: 'Tornado Warning', severity: 'Severe' } };
  presentAlerts([alert], { status: 'ok', checkedAt });
  assert.equal(section.classList.contains('hidden'), false);
  assert.equal(status.classList.contains('hidden'), false);
  dismissAlert(alert);
  assert.equal(section.classList.contains('hidden'), true);
  assert.equal(status.classList.contains('hidden'), false);
  assert.match(status.textContent, /1 active alert \(1 dismissed\)/);
});

test('weather status separates fetch time, old station observation, and forecast temperature', () => {
  setup('weather-data-status');
  const now = Date.parse('2026-03-01T12:00:00Z');
  updateDataStatus({ stationId: 'KXYZ', observation: { timestamp: '2026-03-01T10:00:00Z' }, forecastPeriod: { temperature: 60 } }, now, now);
  assert.match(elements.get('weather-data-status').textContent, /App fetched/);
  assert.match(elements.get('weather-data-status').textContent, /NWS observation \(KXYZ\): 120 min ago \(old\)/);
  assert.match(elements.get('weather-data-status').textContent, /Temperature: NWS forecast/);
  updateDataStatus({ observation: {} }, null, now);
  assert.match(elements.get('weather-data-status').textContent, /fetch time unavailable.*observation time unavailable/i);
});

test('search submits on Enter without the search button and waits for text composition', async () => {
  setup('location-input', 'autocomplete-list', 'search-wrapper', 'toast-container');
  const input = elements.get('location-input');
  input.value = ' Indianapolis ';
  bindSearchAutocomplete();
  const originalFetch = globalThis.fetch;
  const requests = [];
  let prevented = 0;
  try {
    globalThis.fetch = async url => {
      requests.push(new URL(url));
      return Response.json([]);
    };
    input.keydown({ key: 'Enter', isComposing: true, preventDefault() { prevented++; } });
    assert.equal(requests.length, 0);
    input.keydown({ key: 'Enter', isComposing: false, preventDefault() { prevented++; } });
    assert.equal(prevented, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get('q'), 'Indianapolis');
    await new Promise(resolve => setTimeout(resolve, 0));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('NWS chance keeps zero, nonzero, and missing values distinct in hourly, daily and detail views', () => {
  setup('hourly-forecast', 'daily-forecast', 'forecast-modal', 'modal-date', 'modal-content', 'forecast-modal-close');
  const periods = [0, 40, null].flatMap((value, index) => {
    const date = `2026-03-0${index + 1}`;
    const probability = { value };
    return [
      { startTime: `${date}T10:00:00-05:00`, endTime: `${date}T11:00:00-05:00`, name: 'Day',
        isDaytime: true, temperature: 70, shortForecast: 'Clear', probabilityOfPrecipitation: probability },
      { startTime: `${date}T20:00:00-05:00`, endTime: `${date}T21:00:00-05:00`, name: 'Night',
        isDaytime: false, temperature: 50, shortForecast: 'Clear', probabilityOfPrecipitation: probability }
    ];
  });
  assert.deepEqual([0, 40, null, undefined].map(value => formatPrecipitationChance({ probabilityOfPrecipitation: { value } })),
    ['0%', '40%', 'Unavailable', 'Unavailable']);
  updateHourlyForecast(periods);
  updateDailyForecast(periods);
  const hourly = elements.get('hourly-forecast').children;
  const daily = elements.get('daily-forecast').children;
  [0, 1, 2].forEach((index) => {
    const expected = ['0%', '40%', 'Unavailable'][index];
    assert.equal(hourly[index * 2].children[3].children[0].children[1].textContent, expected);
    assert.equal(daily[index].children[1].children[1].children[1].textContent,
      index === 2 ? 'Chance unavailable' : `${expected} chance`);
    showForecastDetails(periods[index * 2], periods[index * 2 + 1]);
    const sections = elements.get('modal-content').children;
    for (const section of sections) {
      assert.equal(section.children[2].children[1].children[1], ` ${expected}`);
    }
  });
});

test('Open-Meteo extras retain minutely data for current rain conditions', async () => {
  const originalFetch = globalThis.fetch;
  const data = {
    minutely_15: {
      time: [new Date().toISOString()],
      precipitation: [1.2],
      precipitation_probability: [60]
    }
  };
  const requests = [];
  try {
    globalThis.fetch = async url => {
      requests.push(new URL(url));
      return Response.json(url.includes('air-quality-api') ? {} : data);
    };
    const extras = await fetchOpenMeteoExtras(40, -85);
    const forecastRequest = requests.find(url => url.hostname === 'api.open-meteo.com');
    assert.equal(forecastRequest.searchParams.get('minutely_15'), 'precipitation,precipitation_probability');
    assert.equal(getMinutelyPrecipCondition(extras.minutely_15), 'Rain');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
