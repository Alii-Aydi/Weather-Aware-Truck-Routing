/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** Matches modules of the given packages under node_modules, with either path separator. */
const vendor = (...packages: string[]) =>
  new RegExp(String.raw`[\\/]node_modules[\\/](${packages.join('|')})[\\/]`)

// The app falls back to the local API when this is unset, which is right for dev and CI but would
// ship a site that calls each visitor's own localhost. Vercel sets VERCEL=1 while building.
if (process.env.VERCEL && !process.env.VITE_API_BASE_URL) {
  throw new Error('Set VITE_API_BASE_URL in the Vercel project (e.g. https://<api-host>/api).')
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  // MapLibre's worker is a module worker (see src/map/maplibreWorker.ts).
  worker: { format: 'es' },
  build: {
    // Vendor libraries change far less often than the app: separate chunks stay cached across
    // deploys and download in parallel. MapLibre and deck.gl are big because they're GL engines.
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'maplibre',
              test: vendor('maplibre-gl', 'react-map-gl', '@vis\\.gl'),
              priority: 30,
            },
            {
              name: 'deckgl',
              test: vendor(
                '@deck\\.gl',
                '@luma\\.gl',
                '@loaders\\.gl',
                '@math\\.gl',
                '@probe\\.gl',
                'mjolnir\\.js',
              ),
              priority: 30,
            },
            { name: 'mui', test: vendor('@mui', '@emotion', '@popperjs'), priority: 20 },
            {
              name: 'react',
              test: vendor(
                'react',
                'react-dom',
                'scheduler',
                'react-redux',
                '@reduxjs',
                'redux',
                'immer',
                'reselect',
              ),
              priority: 20,
            },
          ],
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    passWithNoTests: true,
  },
})
