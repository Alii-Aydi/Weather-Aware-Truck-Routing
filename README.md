# Weather-Aware Truck Routing

Helps a truck driver pick the safest route. For each of up to three route options it forecasts
the weather at the hour the truck will actually be at each checkpoint, scores the risk with the
provided rules (adjusted for load weight), and recommends a route by weighing risk against travel
time. Everything is drawn on a map, together with a corridor weather heatmap you can scrub
through the next 48 hours.

Pick the start and destination by typing a place, or by clicking the map: the first click sets
From, the next sets To, and both pins can be dragged. The map opens where the user is, if the
browser shares its location.

- **Live app:** https://weather-aware-truck-routing-kappa-three.vercel.app/
- **API health:** https://truck-routing-api-254475472529.us-east4.run.app/api/health
- **Walkthrough:** _Loom URL_

## Stack

| Layer | Choice |
|---|---|
| Frontend | React 19, TypeScript, Vite, MUI, Redux Toolkit (RTK Query for server state, one UI slice) |
| Map | MapLibre GL (OpenFreeMap basemap, no key) with deck.gl layers interleaved in the map |
| Backend | Django 6, Django REST Framework, Python 3.14 (uv), gunicorn |
| Data | PostgreSQL (Neon), Redis (Upstash) for the weather/geocode cache and throttle counters |
| Providers | TomTom (truck routing, geocoding), Open-Meteo (hourly forecasts) |
| Hosting | Google Cloud Run (API, scale to zero), Vercel (web) |

Everything runs on free tiers. Kubernetes and Celery were left out on purpose: a trip is planned
in one request of a few seconds, so a queue would add moving parts without helping the user.

## How a trip is planned

```mermaid
flowchart LR
  UI[React app] -- POST /api/trips --> API[Django on Cloud Run]
  API --> TT[TomTom<br/>truck routes]
  API --> OM[Open-Meteo<br/>hourly forecast]
  API <--> R[(Upstash Redis<br/>cache)]
  API --> PG[(Neon Postgres<br/>trips)]
  UI -- GET /api/trips/id/heatmap --> API
```

`trips/services/planner.py` runs these steps in order:

1. Validate the input: interval 10, 25 or 50 mi; load 0 to 80,000 lb; departure between one hour
   ago and seven days ahead.
2. Read the departure as wall-clock time **at the origin** (offline time-zone lookup), so the
   viewer's browser time zone can't shift the result.
3. Ask TomTom for truck routes (vehicle weight = 35,000 lb tare + load, 53' trailer). If it returns
   fewer than three distinct routes, try `shortest` and `eco` variants and detours through via
   points offset to each side. Routes sharing 90% or more of their road with an already selected one
   count as duplicates, and anything slower than 1.6x the fastest is dropped. The UI says so when fewer
   than three remain.
4. Place checkpoints along each route (mile 0, every N miles, destination) and compute each
   checkpoint's ETA from TomTom's per-instruction travel times, so highway and city speeds and
   departure-time traffic are reflected. Optional hours-of-service breaks shift later ETAs.
5. Fetch the forecast for every checkpoint at its ETA, classify it, total the risk per route, rank
   the routes and write the rationale.
6. Save the trip and return it. The heatmap is a second request, so routes appear immediately.

Every trip has a URL (`/trip/<id>`). The heatmap is frozen with the trip, so a shared link shows
exactly what the planner saw.

## Rule interpretation

The brief's table leaves a few gaps. Each decision below is pinned by a unit test in
`backend/tests/domain/`, and the thresholds exist in one place only: `backend/domain/risk.py`. The
frontend never re-implements them; even the heatmap's risk layer is classified in Python.

### Thresholds

The ranges in the table share endpoints (rain 0.10–0.25 and 0.25–0.50). A shared endpoint goes to
the **higher** class, except where the next class is written with a strict ">" (No Travel).

| Level | Wind (mph, sustained) | Rain (in/hr) | Snow (in/hr) |
|---|---|---|---|
| Low | w < 25 | r < 0.10 | s < 0.5 |
| Moderate | 25 ≤ w < 35 | 0.10 ≤ r < 0.25 | 0.5 ≤ s < 1.0 |
| High | 35 ≤ w < 45 | 0.25 ≤ r < 0.50 | 1.0 ≤ s < 2.0 |
| Severe | 45 ≤ w < 55 | 0.50 ≤ r ≤ 1.00 | 2.0 ≤ s ≤ 3.0 |
| No Travel | w ≥ 55 | r > 1.00 | s > 3.0 |

Integer wind ranges ("25–34") are read as 25 ≤ w < 35, so 34.6 mph is Moderate. Values are
rounded to display precision **before** classification, so the UI can never show "25.0 mph, Low".

### Load weight (wind only, strict ">" on weight)

- 45 ≤ w < 55 and load > 30,000 lb → No Travel (instead of Severe)
- 35 ≤ w < 45 and load > 40,000 lb → Severe (instead of High)
- Exactly 30,000 or 40,000 lb is not escalated.

### Checkpoint level

`level = max(wind after load rule, rain, snow)`, with the deciding factor and a readable reason
("Wind 38 mph with 42,000 lb load → Severe"). Missing data is **Unknown**, never silently Low.

### Which weather value applies at an ETA

- **Wind** uses `wind_speed_10m` (sustained), interpolated between the two hourly samples around
  the ETA. Gusts are always shown, and a "Judge wind by: gusts" option exists, off by default
  because the table says "wind".
- **Rain** is `rain + showers`, **snow** is `snowfall`. Open-Meteo stamps these accumulations at the
  end of their hour (15:00 covers 14:00–15:00), so the ETA uses the bucket that contains it.
- Units are requested in mph and inches, and `hourly_units` is still read and converted, so a
  unit change upstream can't silently skew the rules.

### Miles and recommendation

Each checkpoint owns the miles closer to it than to its neighbours, and the owned miles add up to
exactly the route length. Routes are sorted by:

```
(no_travel_miles, unknown_miles, severe_miles, high_miles, avg_risk, travel_time)
```

- No Travel ranks first. The brief's list starts at Severe, but recommending a route the rules
  forbid would be wrong.
- Miles without a forecast come next. If a forecast request fails, that route's gaps would
  otherwise add no Severe miles and could beat a route whose Severe miles were actually measured.
- "Balancing risk and travel time" is read as the brief's priority order: risk decides first and
  time breaks ties. The UI shows what the safer choice costs ("Slower than Route A: +18 min").
- If every route has No Travel miles, they are still ranked, under a "No Travel conditions on
  every route" warning that names the mile and time where the recommended route first hits them.

### Hours of service (on by default)

A simplified FMCSA model: a 30-minute break after 8 hours of driving and a 10-hour rest after 11.
Breaks are placed where the limit is hit, shift every later ETA, and are drawn on the map. The
70-hour/8-day cycle, loading time and fuel stops are not modelled.

## Map and heatmap performance

40% of the grade is smoothness, so the slider has its own path that never touches React or the
network:

1. The heatmap payload is a compact grid (base64 `uint8`, one byte per cell and hour) covering a
   30-mile corridor around the routes. Cells outside the corridor are never fetched.
2. A Web Worker turns it into 49 hourly images (one per hour, 0 to 48 h), sampling rows evenly in
   Web Mercator so the stretched image lines up with the map. Weather layers are interpolated
   bilinearly; the risk layer uses the nearest cell because it is categorical.
3. Each frame is a deck.gl `BitmapLayer` with a stable id, so its texture is uploaded once. Playback
   crossfades two adjacent frames; risk snaps to the nearest hour instead of blending colours.
4. The slider hour lives in a tiny observable store, not Redux. Moving it calls
   `overlay.setProps` and updates the time readout through refs, so no React component re-renders
   while scrubbing. Truck markers move along each route to their position at the slider time.

Measured on the production build (Chrome DevTools trace, scrubbing 0 → 48 → 0 h twice):

| | Result |
|---|---|
| Scrub, no throttling | display refresh rate (139 fps), worst frame 8 ms, 0 long tasks |
| Scrub, 4x CPU throttling | 56 fps, 0 long tasks |
| Lighthouse (desktop and mobile) | Accessibility 100, Best Practices 100, SEO 100 |
| Load | LCP 219 ms, CLS 0.01 |

Vendor code (MapLibre, deck.gl, MUI, React) is split into separately cached chunks; the app's own
code is about 44 KB.

## Staying inside free quotas

Open-Meteo counts its free limit per **location** (600/min, 10,000/day), and TomTom allows 2,500
requests a day.

- Checkpoints are snapped to 0.05° cells, so overlapping routes share forecasts.
- Forecasts are cached in Redis for 45 minutes, keyed by cell. Repeating a trip within the hour
  costs nothing, and heatmap grid lines fall on fixed multiples so neighbouring trips share cells.
- Requests are batched (up to 100 locations each). A 429 response backs off and retries once, then
  degrades those checkpoints to Unknown instead of failing the trip.
- The heatmap grid is sized so no more than 300 cells fall inside the corridor.
- Place searches and the addresses of dropped pins are cached for a week (pins per ~10 m cell).
- Rate limits: 120 requests/min per client and 10 trip plans/min. They fail open if Redis is down.

## Code layout

```
backend/
  domain/          pure Python, no Django or HTTP: risk rules, geometry, ETAs and HOS,
                   weather-at-ETA, ranking, heatmap corridor grid
  integrations/    TomTom and Open-Meteo clients returning provider-neutral dataclasses; cache
  trips/           Django app: models, serializers, thin views
    services/      planner (orchestration), routing, weather, heatmap
  tests/           domain table tests, mocked-HTTP integration tests, API tests
frontend/src/
  app/             store, RTK Query API, UI slice, slider time store, URL sync
  features/        planner form (typeahead or map pins), results (recommendation, route cards,
                   checkpoint table)
  map/             MapLibre + deck.gl layers, planner pins, timeline dock, legend, heatmap worker
  lib/             formatting, units, risk labels and colours (no thresholds)
```

Distances and times are SI internally (meters, seconds, UTC) and become miles and local time only
at the API and UI edges. Weather values are the exception: the rule table is written in mph and
in/hr, so the Open-Meteo client converts to those units once, at the provider edge, and the
classifier compares against the table's own numbers with no conversion rounding at the
thresholds.

## Running locally

Requirements: Python 3.14 with [uv](https://docs.astral.sh/uv/), Node 24, and a free
[TomTom API key](https://developer.tomtom.com).

```bash
# API: http://localhost:8000/api/health
cd backend
cp .env.example .env          # set TOMTOM_API_KEY; SQLite + in-memory cache by default
uv sync
uv run python manage.py migrate
uv run python manage.py runserver 8000

# Web: http://localhost:5173
cd frontend
cp .env.example .env.local
npm install
npm run dev
```

`DATABASE_URL` and `REDIS_URL` are optional locally. `docker compose up -d db redis` starts local
Postgres and Redis if you want to match production.

## Tests and checks

```bash
cd backend && uv run pytest && uv run ruff check . && uv run ruff format --check .
cd frontend && npm run typecheck && npm run lint && npm run test && npm run build
```

236 backend tests (98% coverage) and 40 frontend tests. GitHub Actions runs everything above on
each push.

## Deployment

**API (Cloud Run).** The image is built locally and pushed to Artifact Registry. Secrets (Django
key, TomTom key, database and Redis URLs) live in Secret Manager, readable only by the service's
own service account. The service scales to zero and is capped at one instance:

```bash
docker build -t us-east4-docker.pkg.dev/<PROJECT>/truck-routing/api:<tag> backend
docker push us-east4-docker.pkg.dev/<PROJECT>/truck-routing/api:<tag>
gcloud run deploy truck-routing-api --image <image> --region us-east4 \
  --min-instances 0 --max-instances 1 --cpu 1 --memory 512Mi --concurrency 20 \
  --cpu-throttling --timeout 60 --allow-unauthenticated \
  --service-account truck-routing-api@<PROJECT>.iam.gserviceaccount.com \
  --set-secrets DJANGO_SECRET_KEY=truck-routing-django-secret:latest,... \
  --set-env-vars DJANGO_DEBUG=0,DJANGO_ALLOWED_HOSTS=...,CORS_ALLOWED_ORIGINS=...
```

Migrations run once from a local shell against Neon. The app calls `/api/health` on page load to
wake the API early, hiding most of the cold start.

**Web (Vercel).** Root directory `frontend`, `VITE_API_BASE_URL` set to the API's `/api` URL.
`vercel.json` rewrites unknown paths to `index.html` so `/trip/<id>` links work, and marks hashed
assets as immutable.

## Limitations and next steps

- Forecasts reach about 16 days, but the heatmap covers 48 hours, as the brief asks. Checkpoints
  past the forecast horizon are Unknown.
- HOS is simplified (no 70-hour cycle, loading or fuel stops), and breaks happen exactly where the
  limit is hit rather than at a real truck stop. Searching for nearby truck stops would be the
  next step.
- Risk only covers wind, rain and snow, as in the brief. Visibility, ice and road closures would
  make it more useful.
- With more traffic: a background job to pre-warm forecasts for popular corridors, and a paid
  routing plan for more alternatives per request.
