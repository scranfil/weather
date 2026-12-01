# Weather

Installable weather PWA: National Weather Service forecasts and alerts, Open-Meteo extras, RainViewer radar, and Blitzortung lightning.

## Quick start

```bash
npm install
npm start
```

Open [http://127.0.0.1:8765/](http://127.0.0.1:8765/). Override the port with `PORT`.

```bash
npm test          # node:test suite
npm run lint      # ESLint
npm run build:css # rebuild Tailwind from css/tailwind-input.css
```

## Architecture

| Piece | Role |
|--------|------|
| `index.html` + `js/*` | Client UI and weather orchestration |
| `server.mjs` | Static file server + same-origin `/nws/*` proxy to `api.weather.gov` |
| `sw.js` | App-shell cache, background alert checks, notification click |
| `vendor/` | Checked-in copies of Leaflet, Font Awesome (solid), and fonts used at runtime |

npm dependencies under `@fontsource/*`, `@fortawesome/*`, and `leaflet` are the upstream sources for refreshing `vendor/`. The browser loads assets from `vendor/`, not `node_modules`.

## NWS proxy

Browsers call NWS through `/nws/...` so the app can send a contact User-Agent without CORS issues. The proxy only allows relative paths under `https://api.weather.gov` (protocol-relative and absolute URLs are rejected).

CARTO basemap keys in `js/config.js` are referer-locked (GitHub Pages vs localhost).

## PWA notes

- Manifest icons: `icon-192.png`, `icon-512.png`, plus `icon.svg`
- Alert notifications are opt-in via **Enable notifications** when alerts are present
- Alert status identifies failed or older NWS checks; saved alerts are not a substitute for current official warnings
- Weather fetch time is separate from the NWS observation age and station. The 15-minute Open-Meteo precipitation outlook is a forecast, not observed radar; temporary failures are retried once, then an explicitly labeled NWS hourly precipitation-chance forecast is shown if available
- NWS precipitation chance preserves 0% and displays unavailable when the forecast omits a usable probability
- Lightning WebSocket starts only when the Lightning control is turned on
- Leaflet CSS/JS load on first radar use

## License

ISC
