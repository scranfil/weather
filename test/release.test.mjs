import './dom-shim.mjs';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fetchActiveAlerts, presentAlerts } from '../js/alerts.js';
import { resetNwsProxyForTests } from '../js/net.js';
import { fetchPrecipitationTimeline } from '../js/nws.js';
import { state } from '../js/state.js';
import {
  formatPrecipitationChance,
  precipitationSlots,
  showForecastDetails,
  updateDailyForecast,
  updateDataStatus,
  updateHourlyForecast,
  updatePrecipitationTimeline
} from '../js/ui.js';

class Element {
  constructor() {
    this.children = [];
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this.hidden = false;
    this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
  }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); return child; }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, callback) { this[name] = callback; }
  focus() {}
}

const elements = new Map();
globalThis.document = {
  getElementById: id => elements.get(id) || null,
  createElement: () => new Element(),
  createTextNode: text => text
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

test('timeline uses location time and treats missing amounts as unknown, not dry', () => {
  setup('precipitation-summary', 'precipitation-timeline', 'precipitation-source');
  const now = Date.parse('2026-11-01T05:30:00Z');
  const data = {
    timezone: 'America/New_York',
    minutely_15_units: { time: 'unixtime', precipitation: 'mm' },
    minutely_15: {
      time: [(now - 900000) / 1000, (now + 900000) / 1000, (now + 3600000) / 1000],
      precipitation: [1, 0, null]
    }
  };
  assert.equal(precipitationSlots(data, now).length, 2);
  updatePrecipitationTimeline(data, { now });
  const slots = elements.get('precipitation-timeline').children;
  assert.equal(slots[0].children[0].textContent, '1:45 AM EDT');
  assert.equal(slots[0].children[2].textContent, '0.00 mm');
  assert.equal(slots[1].children[0].textContent, '1:30 AM EST');
  assert.equal(slots[1].children[2].textContent, 'No data');
  updatePrecipitationTimeline({ ...data, minutely_15_units: {} }, { now });
  assert.match(elements.get('precipitation-summary').textContent, /unavailable/);
  assert.equal(elements.get('precipitation-timeline').children.length, 0);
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

test('NWS hourly fallback labels percentages and missing chances without claiming 15-minute amounts', () => {
  setup('precipitation-summary', 'precipitation-timeline', 'precipitation-source');
  const now = Date.parse('2026-03-01T12:00:00Z');
  const hourlyPeriods = [
    { startTime: '2026-03-01T07:00:00-05:00', endTime: '2026-03-01T08:00:00-05:00', probabilityOfPrecipitation: { value: 0 } },
    { startTime: '2026-03-01T08:00:00-05:00', endTime: '2026-03-01T09:00:00-05:00', probabilityOfPrecipitation: { value: 70 } },
    { startTime: '2026-03-01T09:00:00-05:00', endTime: '2026-03-01T10:00:00-05:00', probabilityOfPrecipitation: { value: null } }
  ];
  updatePrecipitationTimeline(null, { hourlyPeriods, timeZone: 'America/New_York', now });
  assert.match(elements.get('precipitation-summary').textContent, /NWS hourly precipitation chances/);
  assert.match(elements.get('precipitation-source').textContent, /not a 15-minute amount/);
  assert.equal(elements.get('precipitation-timeline').attributes['aria-label'], 'Hourly precipitation chances from NWS');
  assert.deepEqual(elements.get('precipitation-timeline').children.map(slot => slot.children[2].textContent),
    ['0%', '70%', 'Unavailable']);
  updatePrecipitationTimeline(null, { hourlyPeriods: [], now });
  assert.match(elements.get('precipitation-summary').textContent, /unavailable/);
  assert.match(elements.get('precipitation-source').textContent, /Open-Meteo and NWS.*unavailable/);
});

test('Open-Meteo precipitation fetch retries a temporary 503 once, not permanent or deferred failures', async () => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  console.warn = () => {};
  const data = { minutely_15: { time: [123], precipitation: [0] } };
  try {
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      return attempts === 1 ? new Response('{}', { status: 503 }) : Response.json(data);
    };
    assert.deepEqual(await fetchPrecipitationTimeline(40, -85), data);
    assert.equal(attempts, 2);

    attempts = 0;
    globalThis.fetch = async () => { attempts++; return new Response('{}', { status: 400 }); };
    assert.equal(await fetchPrecipitationTimeline(40, -85), null);
    assert.equal(attempts, 1);

    attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      return new Response('{}', { status: 429, headers: { 'Retry-After': '60' } });
    };
    assert.equal(await fetchPrecipitationTimeline(40, -85), null);
    assert.equal(attempts, 1);

    attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      if (attempts === 1) throw new TypeError('Temporary network failure');
      return Response.json(data);
    };
    assert.deepEqual(await fetchPrecipitationTimeline(40, -85), data);
    assert.equal(attempts, 2);

    attempts = 0;
    globalThis.fetch = async () => { attempts++; return new Response('invalid json'); };
    assert.equal(await fetchPrecipitationTimeline(40, -85), null);
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});
