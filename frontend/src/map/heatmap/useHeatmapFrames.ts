import { useEffect, useRef, useState } from 'react'

import type { HeatmapLayer, HeatmapPayload } from '../../app/types'
import type { BuildRequest, BuildResponse } from './heatmapWorker'

export interface HeatmapFrames {
  layer: HeatmapLayer
  bounds: [number, number, number, number]
  frames: ImageBitmap[]
  peak: number
}

/** Layers built for one payload. Replaced (never mutated) so React sees every change. */
interface Built {
  payload: HeatmapPayload
  layers: ReadonlyMap<HeatmapLayer, HeatmapFrames>
}

const KEEP_LAYERS = 2 // ~12 MB of bitmaps per layer: the current one and the one before it
const RELEASE_DELAY_MS = 500 // let deck.gl drop the old layers before their bitmaps are closed
const DEFAULT_BUFFER_MI = 30 // older snapshots predate buffer_mi

/** The worker caches the corridor tube under this key, so it must change whenever the grid or the
 * routes do. Two trips can share a departure minute and a grid corner, so key on the full grid
 * plus each route's vertex count and endpoints. */
function tubeKey(payload: HeatmapPayload, paths: [number, number][][]): string {
  const { west, north, east, south, nx, ny } = payload.grid
  const routes = paths.map((p) => `${p.length}:${p[0]}:${p[p.length - 1]}`).join(';')
  return `${west},${north},${east},${south},${nx}x${ny}|${routes}`
}

/**
 * Frames for ``layer`` of ``payload``, built in a Web Worker as ImageBitmaps.
 *
 * The result is derived during render from what has been built, so a new trip or layer never
 * shows stale frames. Bitmaps that fall out of the cache are closed shortly after.
 */
export function useHeatmapFrames(
  payload: HeatmapPayload | undefined,
  layer: HeatmapLayer | null,
  paths: [number, number][][],
): HeatmapFrames | null {
  const [built, setBuilt] = useState<Built | null>(null)
  const workerRef = useRef<Worker | null>(null)
  const requests = useRef(new Map<number, { payload: HeatmapPayload; layer: HeatmapLayer }>())
  const nextId = useRef(0)
  const wanted = useRef<{ payload?: HeatmapPayload; layer: HeatmapLayer | null }>({ layer: null })

  useEffect(() => {
    wanted.current = { payload, layer }
  }, [payload, layer])

  useEffect(() => {
    const worker = new Worker(new URL('./heatmapWorker.ts', import.meta.url), { type: 'module' })
    const pending = requests.current
    worker.onmessage = ({ data }: MessageEvent<BuildResponse>) => {
      const request = pending.get(data.id)
      pending.delete(data.id)
      if (!request || request.payload !== wanted.current.payload) {
        data.frames.forEach((frame) => frame.close()) // built for a trip that's gone
        return
      }
      const entry: HeatmapFrames = {
        layer: data.layer,
        bounds: data.bounds,
        frames: data.frames,
        peak: data.peak,
      }
      setBuilt((prev) => {
        const layers = new Map(prev?.payload === request.payload ? prev.layers : [])
        layers.delete(entry.layer)
        layers.set(entry.layer, entry)
        for (const key of layers.keys()) {
          if (layers.size <= KEEP_LAYERS) break
          if (key !== wanted.current.layer && key !== entry.layer) layers.delete(key)
        }
        return { payload: request.payload, layers }
      })
    }
    workerRef.current = worker
    return () => {
      worker.terminate()
      workerRef.current = null
      pending.clear()
    }
  }, [])

  // Ask the worker for a layer that isn't built or on its way.
  useEffect(() => {
    const worker = workerRef.current
    if (!worker || !payload || !layer) return
    if (built?.payload === payload && built.layers.has(layer)) return
    const inFlight = [...requests.current.values()].some(
      (r) => r.payload === payload && r.layer === layer,
    )
    if (inFlight) return
    const id = ++nextId.current
    requests.current.set(id, { payload, layer })
    const request: BuildRequest = {
      id,
      layer,
      grid: payload.grid,
      hours: payload.hours,
      noData: payload.no_data,
      mask: payload.mask,
      values: payload.layers[layer],
      paths,
      bufferMi: payload.buffer_mi ?? DEFAULT_BUFFER_MI,
      tubeKey: tubeKey(payload, paths),
    }
    worker.postMessage(request)
  }, [payload, layer, built, paths])

  // Close bitmaps that are no longer cached, after deck.gl has moved off them.
  const live = useRef(new Set<HeatmapFrames>())
  useEffect(() => {
    const next = new Set(built?.layers.values() ?? [])
    const dropped = [...live.current].filter((entry) => !next.has(entry))
    live.current = next
    if (dropped.length === 0) return
    const timer = window.setTimeout(
      () => dropped.forEach((e) => e.frames.forEach((f) => f.close())),
      RELEASE_DELAY_MS,
    )
    return () => window.clearTimeout(timer)
  }, [built])

  // Free everything on unmount.
  useEffect(
    () => () => {
      for (const entry of live.current) entry.frames.forEach((frame) => frame.close())
      live.current.clear()
    },
    [],
  )

  if (!payload || !layer || built?.payload !== payload) return null
  return built.layers.get(layer) ?? null
}
