# Taipei Rubbish Truck Map (tw-truck-map)

A dual-city rubbish truck map combining public data from **New Taipei City** (live GPS) and **Taipei City** (schedules). Users can see nearby trucks, distinguish live GPS from scheduled runs, and check when each city's data was last updated.

Desktop and mobile have independent layouts (it automatically switches to the desktop dashboard at 1200px and above).

![tw-truck-map demo](assets/intro.gif)

## Data sources

| City | API | Content | CORS |
|------|-----|---------|------|
| New Taipei | `data.ntpc.gov.tw` | Live truck GPS + route stops | Not allowed |
| Taipei | `data.taipei` | Route schedules (per-stop arrival/departure times), no live GPS | Not allowed |
| Address lookup | `nominatim.openstreetmap.org` | Reverse + forward geocoding | User-Agent restricted |

CORS in development is handled by the proxy in [vite.config.js](vite.config.js) (`/api/ntpc`, `/api/taipei`, `/api/geocode`). The [Vercel rewrites](vercel.json) provide same-origin production routes for these APIs; deployments on other hosts need an equivalent proxy. The Nominatim rewrite is currently transparent: it does not enforce the one-request-per-second policy or set an app-specific identifying `User-Agent`, so production geocoding should move to a server-side handler before usage grows.

## Development

The map uses CARTO basemap tiles, which require a free API key (since 2026-09-25). Get one at https://carto.com/basemaps/apikey and put it in `.env.local`:

```bash
VITE_CARTO_KEY=your_key_here
```

For deployment, add the same `VITE_CARTO_KEY` variable in your hosting provider's environment settings (e.g. Vercel → Project → Settings → Environment Variables) and redeploy. The key is visible in the browser, so restrict it to your domains in the CARTO dashboard.

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # outputs to dist/
npm run preview  # preview the production build
npm run lint
```

Requires Node 18+. The first dev startup fetches 4000+ schedule records from `data.taipei` (~6s); raw data is cached in localStorage for offline use (7-day hard TTL) and refreshed in the background. Production builds include an installable PWA app shell; the service worker caches the app assets but never caches API responses.

## Testing

End-to-end tests with [Playwright](https://playwright.dev/), covering the app shell/tab navigation, install manifest and offline state, the desktop/mobile layout switch, the settings panel (dark mode, density, language, location), saved-place alerts, and the saved-places add/delete flow.

```bash
npx playwright install   # first run only, downloads browser binaries
npm test                 # headless run
npm run test:ui          # interactive UI mode
```

[`playwright.config.ts`](playwright.config.ts) starts the dev server itself (`webServer`), so `npm run dev` doesn't need to be running first. It also pins a fixed geolocation so the app's GPS-on-load flow doesn't hit a real permission prompt or the 8s timeout fallback.

Tests never hit the live New Taipei / Taipei / Nominatim APIs — [`tests/mocks.ts`](tests/mocks.ts) stubs all three so runs are deterministic and don't depend on those government endpoints being up. Runs on every push/PR via [`.github/workflows/playwright.yml`](.github/workflows/playwright.yml).

## Key features

- **Map** — Leaflet + CartoDB base tiles (Voyager / Dark_All dual themes), auto-fits bounds to frame the user's location together with the nearest 20 trucks.
- **Nearby trucks list** — sorted by distance; tap any truck → the map focuses and zooms in on it (zoom 17).
- **Filter (FilterPopover)** — "All / Live New Taipei / Scheduled Taipei"; per-run waste type is not present in the official data, so those filters are visibly unavailable rather than guessing.
- **Address search** — fuzzy match over deduplicated names from the 4000+ stops (including district/village); on selection the map recenters on that address and re-sorts trucks.
- **Saved places** — persisted in localStorage, shows the next truck nearest to each place.
- **Arrival alerts** — optional browser notifications for Taipei scheduled trucks, checked while the app is open; saved-place alerts require a resolved location.
- **Installable and offline-ready** — install prompt where supported, cached app shell and recent data available offline.
- **Tooltip** — a hover tooltip portalled to `document.body`, ideal for showing full text inside `overflow:hidden` containers.
- **This week's collection days / sorting guide** — static content, defined in [src/data/staticData.js](src/data/staticData.js).
- **Dark mode + density toggle** — via the settings panel.
- **Language toggle** — English / Traditional Chinese, via the settings panel; defaults to English (see [src/i18n.jsx](src/i18n.jsx)).

## Architecture

```
src/
├── App.jsx                     Main entry; manages data fetch / GPS / focusedLocation / truckFilter,
│                                switches between desktop (DesktopDashboard) and mobile
│                                (TabBar + MapScreen ...) by viewport width.
├── components/
│   ├── desktop-dashboard.jsx   Desktop dashboard (map + nearby list + saved + guide + weekly calendar)
│   ├── map-screen.jsx          Mobile map page (full-bleed map + bottom BottomSheet)
│   ├── map-gl.jsx              Leaflet wrapper, truckDivIcon / FitBoundsOnChange / zoom control
│   ├── truck-waste-types.jsx   Shared rendering for known or unavailable per-run waste types
│   ├── ios-frame.jsx           iOS frame shell for the mobile layout
│   ├── other-screens.jsx       Mobile tabs (Times / Search / Saved / Guide)
│   ├── shared.jsx              Shared UI (theme, Icon, WasteChip, FilterPopover, Tooltip, TabBar)
│   └── AddFavoriteModal.jsx    Add-saved-place dialog (with forward-geocoding confirmation)
└── data/
    ├── DataContext.jsx         React context wrapper
    ├── taipei.js               Dual-city data fetch / merge / distance calc / filter helper
    ├── staticData.js           Waste-type colour tokens, default locations, weekly calendar, sorting guide
    └── useFavorites.js         Saved-places hook (localStorage)
```

### Data flow

1. `App.jsx` gets GPS → `fetchTaipeiData(userLocation)` → processes and stores into `data` state.
2. Fetches NTPC live trucks + Taipei schedules in parallel, merges them, and sorts by distance.
3. NTPC stops (3.4MB) are lazy-loaded only the first time search is opened, then merged into the existing cache.
4. `focusedLocation` (tapping a saved place / search dropdown / a truck) makes the map re-fit bounds or `setView` to a given zoom.
5. `truckFilter` (`{ source, types }`) is applied on both the list and map sides via `applyTruckFilter()`; unknown waste types stay visible and the UI explains that type filtering is unavailable.

### Tooltip component

The `<Tooltip>` in [shared.jsx](src/components/shared.jsx):

```jsx
<Tooltip content="Full text" dark={dark} side="bottom" delay={150}>
  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
    Truncated text
  </span>
</Tooltip>
```

Characteristics:
- Uses `createPortal` to float to `document.body`, escaping any ancestor's `overflow: hidden`.
- `Children.only` + `cloneElement` wires events onto the trigger without adding a wrapper, so it doesn't break flex layout.
- Built-in 150ms hover delay (avoids flicker when quickly moving across it); recalculates coordinates on scroll/resize.
- `role="tooltip"` + dynamic `aria-describedby`, screen-reader friendly.

## Known limitations

- Neither city's truck data identifies the waste type for each run. The app marks this as unknown and disables per-run waste-type filtering until a reliable source is available.
- The Vercel rewrites avoid browser CORS errors, but Nominatim production requests still need app-identifying headers and policy-compliant rate limiting.
- Nominatim has a [usage policy](https://operations.osmfoundation.org/policies/nominatim/) (1 req/sec + required User-Agent); rate-limit yourself when searching frequently.
```