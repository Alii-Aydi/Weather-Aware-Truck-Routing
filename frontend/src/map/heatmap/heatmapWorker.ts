/// <reference lib="webworker" />
/**
 * Builds all hourly frames for one heatmap layer off the main thread and hands them back as
 * transferable ImageBitmaps, so scrubbing the slider is a texture swap with no pixel work.
 */
import type { HeatmapLayer } from '../../app/types'
import {
  buildLut,
  decodeBase64,
  frameGeometry,
  layerPeak,
  renderFrame,
  tubeAlpha,
  type Grid,
} from './frames'

export interface BuildRequest {
  id: number
  layer: HeatmapLayer
  grid: Grid
  hours: number
  noData: number
  mask: string
  values: string
  /** route paths ([lon, lat]) and buffer radius, for the smooth corridor outline */
  paths: [number, number][][]
  bufferMi: number
  /** identifies the trip, so the tube is computed once for all four layers */
  tubeKey: string
}

export interface BuildResponse {
  id: number
  layer: HeatmapLayer
  bounds: [number, number, number, number]
  frames: ImageBitmap[]
  /** see layerPeak: 0 = zero everywhere in the corridor, -1 = no data */
  peak: number
}

let tubeCache: { key: string; alpha: Float32Array } | null = null

self.onmessage = async (event: MessageEvent<BuildRequest>) => {
  const { id, layer, grid, hours, noData, mask, values, paths, bufferMi, tubeKey } = event.data
  const geom = frameGeometry(grid)
  if (tubeCache?.key !== tubeKey)
    tubeCache = { key: tubeKey, alpha: tubeAlpha(geom, paths, bufferMi) }
  const tube = tubeCache.alpha
  const maskBytes = decodeBase64(mask)
  const valueBytes = decodeBase64(values)
  const lut = buildLut(layer)
  const frames: ImageBitmap[] = []
  for (let hour = 0; hour < hours; hour++) {
    const pixels = new Uint8ClampedArray(geom.width * geom.height * 4)
    renderFrame(
      geom,
      grid,
      maskBytes,
      valueBytes,
      hour,
      lut,
      layer === 'risk',
      noData,
      pixels,
      tube,
    )
    frames.push(await createImageBitmap(new ImageData(pixels, geom.width, geom.height)))
  }
  const peak = layerPeak(maskBytes, valueBytes, grid.nx * grid.ny, noData)
  const response: BuildResponse = { id, layer, bounds: geom.bounds, frames, peak }
  ;(self as unknown as DedicatedWorkerGlobalScope).postMessage(response, frames)
}
