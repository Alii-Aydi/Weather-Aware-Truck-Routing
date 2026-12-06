/**
 * MapLibre 6 is ESM-only and resolves its worker with `new URL(name, import.meta.url)`
 * at runtime, which Vite can neither pre-bundle (dev) nor emit (build). Instead we let
 * Vite bundle the worker as its own ES-module entry and hand MapLibre the final URL.
 * Must run before the first map is created (imported for side effects in main.tsx).
 */
import { setWorkerUrl } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

setWorkerUrl(workerUrl)
