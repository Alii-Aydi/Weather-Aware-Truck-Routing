# Weather-Aware Truck Routing

Helps a truck driver choose the safest route by combining routing alternatives, hour-by-hour
weather at the truck's ETA along each route, load-aware risk rules, and travel time.

> 🚧 Work in progress. The full README (architecture, rule interpretation, screenshots, deploy)
> lands with the implementation. Design notes: [`docs/PLAN.md`](docs/PLAN.md).

## Stack
React 19 · TypeScript · MUI · Redux Toolkit · MapLibre GL + deck.gl — Django 6 · DRF ·
PostgreSQL (Neon) · Redis (Upstash) — Google Cloud Run · Vercel — TomTom (routing/geocoding) ·
Open-Meteo (weather)

## Run locally

```bash
# API  (http://localhost:8000/api/health)
cd backend
cp .env.example .env          # set DJANGO_DEBUG=1, add TOMTOM_API_KEY
uv sync
uv run python manage.py migrate
uv run python manage.py runserver 8000

# Web  (http://localhost:5173)
cd frontend
cp .env.example .env.local
npm install
npm run dev
```

Tests: `cd backend && uv run pytest` · `cd frontend && npm test`
