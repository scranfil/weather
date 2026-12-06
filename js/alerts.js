import { DISMISSED_ALERTS_KEY, STALE_DATA_MS } from './config.js';
import { fetchWithTimeout } from './net.js';
import { updateAlertPolygons } from './radar.js';
import { state } from './state.js';

export function loadDismissedAlertIds() {
  try {
    const saved = localStorage.getItem(DISMISSED_ALERTS_KEY);
    if (!saved) return;
    const parsed = JSON.parse(saved);
    if (Array.isArray(parsed)) {
      state.dismissedAlertIds = new Set(parsed.filter(Boolean));
    }
  } catch (error) {
    state.dismissedAlertIds = new Set();
  }
}

function persistDismissedAlertIds() {
  try {
    localStorage.setItem(DISMISSED_ALERTS_KEY, JSON.stringify([...state.dismissedAlertIds]));
  } catch (error) {
    // ignore persistence failures
  }
}

export function isAlertDismissed(feature) {
  const id = feature?.id || feature?.properties?.id || feature?.properties?.event;
  return Boolean(id && state.dismissedAlertIds.has(id));
}

export function updateMainAlertStrip(alerts) {
  const strip = document.getElementById('main-alert-strip');
  const text = document.getElementById('main-alert-strip-text');
  if (!strip || !text) return;
  const visible = (alerts || []).filter(alert => {
    const eventName = (alert.properties?.event || '').toLowerCase();
    return !isAlertDismissed(alert) && (eventName.includes('warning') || eventName.includes('tornado') || eventName.includes('severe'));
  });
  if (!visible.length) {
    strip.classList.add('hidden');
    return;
  }
  const top = visible[0].properties;
  text.textContent = `${top.event || 'Alert'}: ${top.headline || top.description || 'Check details below.'}`;
  strip.classList.remove('hidden');
}

/** Sync state from an already-granted permission without prompting. */
export function syncNotificationPermission() {
  if (!('Notification' in window)) return;
  state.notificationsReady = Notification.permission === 'granted';
  updateEnableAlertsButton();
}

export function updateEnableAlertsButton() {
  const btn = document.getElementById('enable-alerts-btn');
  if (!btn) return;
  if (!('Notification' in window)) {
    btn.classList.add('hidden');
    return;
  }
  if (Notification.permission === 'granted' || state.notificationsReady) {
    btn.classList.add('hidden');
    return;
  }
  if (Notification.permission === 'denied') {
    btn.classList.add('hidden');
    return;
  }
  btn.classList.remove('hidden');
}

/** Prompt only after an explicit user action (e.g. Enable alerts). */
export async function enableAlertNotifications() {
  if (!('Notification' in window)) {
    const { showToast } = await import('./ui.js');
    showToast('Notifications are not supported in this browser.', 'warning');
    return false;
  }
  if (Notification.permission === 'granted') {
    state.notificationsReady = true;
    updateEnableAlertsButton();
    return true;
  }
  if (Notification.permission === 'denied') {
    const { showToast } = await import('./ui.js');
    showToast('Notifications are blocked in browser settings.', 'warning');
    updateEnableAlertsButton();
    return false;
  }
  const perm = await Notification.requestPermission();
  state.notificationsReady = perm === 'granted';
  updateEnableAlertsButton();
  const { showToast } = await import('./ui.js');
  if (state.notificationsReady) showToast('Weather alert notifications enabled', 'success');
  else showToast('Notifications were not enabled.', 'info');
  return state.notificationsReady;
}

/** @deprecated Use enableAlertNotifications after a user gesture. */
export async function requestNotificationPermission() {
  return enableAlertNotifications();
}

async function fireAlertNotification(eventName, headline) {
  if (!state.notificationsReady) return;

  const title = `⚠️ ${eventName}`;
  const options = {
    body: headline,
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    tag: eventName,
    renotify: true
  };

  try {
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.ready;
      if (registration?.showNotification) {
        await registration.showNotification(title, options);
        return;
      }
    }
  } catch (error) {
    // Fall back to the legacy constructor if the service worker path is unavailable.
  }

  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    const n = new Notification(title, options);
    n.onclick = () => { window.focus(); n.close(); };
  }
}

export function updateAlerts(features) {
  const section = document.getElementById('alerts-section');
  const list = document.getElementById('alerts-list');
  if (!section || !list) return;
  list.replaceChildren();

  const visibleFeatures = (features || []).filter(feature => !isAlertDismissed(feature));
  if (!visibleFeatures.length) {
    document.getElementById('enable-alerts-btn')?.classList.add('hidden');
    return;
  }
  updateEnableAlertsButton();
  visibleFeatures.forEach((feature, idx) => {
    const props = feature.properties || {};
    const severity = (props.severity || 'Unknown').toLowerCase();
    const eventName = props.event || 'Weather Alert';
    const headline = props.headline || props.description || 'Stay weather-aware in your area.';
    const sentAt = Date.parse(props.sent);
    const description = props.description || '';
    const areaDesc = props.areaDesc || '';
    const expiresAt = Date.parse(props.expires);

    const card = document.createElement('div');
    const variant = severity.includes('moderate') ? 'warning' : severity.includes('minor') ? 'watch' : '';
    card.className = `alert-card ${variant} rounded-2xl p-4`;

    const timeText = Number.isFinite(sentAt)
      ? new Date(sentAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
      : 'time unavailable';
    const expiresText = Number.isFinite(expiresAt)
      ? new Date(expiresAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
      : '';

    const detailId = `alert-detail-${idx}`;

    const header = document.createElement('div');
    header.className = 'flex items-center justify-between gap-3 mb-1';
    const eventEl = document.createElement('div');
    eventEl.className = 'text-sm font-semibold text-orange-100';
    eventEl.textContent = eventName;
    const rightHeader = document.createElement('div');
    rightHeader.className = 'flex items-center gap-2';
    const sevEl = document.createElement('div');
    sevEl.className = 'text-[11px] uppercase tracking-wide text-zinc-300';
    sevEl.textContent = severity;
    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'alert-dismiss text-zinc-300 hover:text-white transition-colors';
    dismissBtn.setAttribute('aria-label', `Dismiss ${eventName}`);
    const dismissIcon = document.createElement('i');
    dismissIcon.className = 'fa-solid fa-xmark text-xs';
    dismissIcon.setAttribute('aria-hidden', 'true');
    dismissBtn.appendChild(dismissIcon);
    dismissBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      dismissAlert(feature);
    });
    const chevron = document.createElement('i');
    chevron.className = 'fa-solid fa-chevron-down text-zinc-400 text-xs transition-transform duration-300 alert-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    rightHeader.append(sevEl, dismissBtn);
    header.append(eventEl, rightHeader);

    const headLineEl = document.createElement('div');
    headLineEl.className = 'text-sm text-zinc-200 leading-snug mb-2';
    headLineEl.textContent = headline;

    const issuedEl = document.createElement('div');
    issuedEl.className = 'text-[11px] text-zinc-400';
    issuedEl.textContent = `Issued ${timeText}${expiresText ? ` — Expires ${expiresText}` : ''}`;

    const detailWrap = document.createElement('div');
    detailWrap.id = detailId;
    detailWrap.className = 'alert-detail';
    detailWrap.hidden = true;
    const inner = document.createElement('div');
    inner.className = 'mt-3 pt-3 border-t border-white/10 space-y-3';

    if (areaDesc) {
      const areaBlock = document.createElement('div');
      const areaTitle = document.createElement('div');
      areaTitle.className = 'text-[11px] uppercase tracking-wide text-zinc-400 mb-1';
      areaTitle.textContent = 'Affected Areas';
      const areaText = document.createElement('div');
      areaText.className = 'text-xs text-zinc-300 leading-relaxed';
      areaText.textContent = areaDesc;
      areaBlock.append(areaTitle, areaText);
      inner.appendChild(areaBlock);
    }
    if (props.instruction) {
      const instructionBlock = document.createElement('div');
      const instructionTitle = document.createElement('div');
      instructionTitle.className = 'text-xs uppercase tracking-wide text-amber-100 mb-1';
      instructionTitle.textContent = 'Safety instructions';
      const instructionText = document.createElement('div');
      instructionText.className = 'text-sm text-zinc-100 leading-relaxed whitespace-pre-line';
      instructionText.textContent = props.instruction;
      instructionBlock.append(instructionTitle, instructionText);
      inner.appendChild(instructionBlock);
    }
    if (description) {
      const descBlock = document.createElement('div');
      const descTitle = document.createElement('div');
      descTitle.className = 'text-[11px] uppercase tracking-wide text-zinc-400 mb-1';
      descTitle.textContent = 'Details';
      const descText = document.createElement('div');
      descText.className = 'text-xs text-zinc-300 leading-relaxed whitespace-pre-line';
      descText.textContent = description;
      descBlock.append(descTitle, descText);
      inner.appendChild(descBlock);
    }

    detailWrap.appendChild(inner);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'alert-toggle text-sm text-amber-100 font-semibold mt-3';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', detailId);
    const toggleLabel = document.createElement('span');
    toggleLabel.textContent = 'Show details and safety guidance ';
    toggle.append(toggleLabel, chevron);
    toggle.addEventListener('click', () => {
      detailWrap.hidden = !detailWrap.hidden;
      toggle.setAttribute('aria-expanded', String(!detailWrap.hidden));
      toggleLabel.textContent = `${detailWrap.hidden ? 'Show' : 'Hide'} details and safety guidance `;
      chevron.style.transform = detailWrap.hidden ? '' : 'rotate(180deg)';
    });

    card.append(header, headLineEl, issuedEl, toggle, detailWrap);
    list.appendChild(card);
  });
}

export function dismissAlert(feature) {
  const id = feature?.id || feature?.properties?.id || feature?.properties?.event;
  if (!id) return;
  state.dismissedAlertIds.add(id);
  persistDismissedAlertIds();
  state.currentAlerts = state.currentAlerts.filter(alert => {
    const alertId = alert?.id || alert?.properties?.id || alert?.properties?.event;
    return alertId !== id;
  });
  updateMainAlertStrip(state.currentAlerts);
  updateAlerts(state.currentAlerts);
  updateAlertPolygons(state.currentAlerts);
  updateAlertStatus();
}

export async function fetchActiveAlerts(lat, lon) {
  try {
    const res = await fetchWithTimeout(`https://api.weather.gov/alerts/active?point=${lat},${lon}`, {}, 8000);
    if (!res.ok) throw new Error(`NWS alerts returned HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.features)) throw new Error('NWS alerts response is missing features');
    return data.features;
  } catch (error) {
    console.warn('Unable to retrieve NWS alerts:', error);
    return null;
  }
}

export function updateAlertStatus(now = Date.now()) {
  const el = document.getElementById('alerts-status');
  if (!el) return;
  const section = document.getElementById('alerts-section');
  section?.classList.toggle('hidden', state.currentAlerts.length === 0);
  const { status, checkedAt, total = 0 } = state.alertStatus || {};
  if (status !== 'ok' || !Number.isFinite(checkedAt)) {
    el.classList.remove('hidden');
    el.textContent = 'NWS alert status unavailable. Refresh or check weather.gov for current alerts.';
    return;
  }
  const time = new Date(checkedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const old = !navigator.onLine || now - checkedAt >= STALE_DATA_MS || state.weatherRefreshFailed;
  el.classList.toggle('hidden', total === 0 && !old);
  const dismissed = Math.max(0, total - state.currentAlerts.length);
  const count = total ? `${total} active alert${total === 1 ? '' : 's'}${dismissed ? ` (${dismissed} dismissed)` : ''}` : 'No active alerts';
  el.textContent = `NWS: ${count} when checked ${time}${old ? ' — may be outdated; refresh or check weather.gov.' : '.'}`;
}

export function presentAlerts(features, status = {}, requestId = null) {
  if (requestId !== null && requestId !== state.weatherRequestId) return;
  const visibleFeatures = (features || []).filter(feature => !isAlertDismissed(feature));
  state.currentAlerts = visibleFeatures;
  state.alertStatus = { ...status, total: (features || []).length };
  updateMainAlertStrip(visibleFeatures);

  if (status.notify) visibleFeatures.forEach(feature => {
    const id = feature.id || feature.properties?.id || feature.properties?.event;
    if (id && !state.seenAlertIds.has(id)) {
      state.seenAlertIds.add(id);
      const props = feature.properties || {};
      const eventName = props.event || 'Weather Alert';
      const headline = props.headline || props.description || 'Check the weather app for details.';
      fireAlertNotification(eventName, headline);
    }
  });

  updateAlerts(visibleFeatures);
  updateAlertStatus();
  updateAlertPolygons(visibleFeatures);
  // Show the opt-in control whenever alerts are visible and permission is still default.
  if (visibleFeatures.length) updateEnableAlertsButton();
}
