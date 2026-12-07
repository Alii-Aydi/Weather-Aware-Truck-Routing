/**
 * Pure helpers that turn the heatmap payload into RGBA frames (run inside a Web Worker).
 *
 * - Rows are sampled evenly in Web-Mercator Y, because deck.gl's BitmapLayer stretches the image
 *   linearly in Mercator space; sampling evenly in latitude would misplace weather by kilometres.
 * - Risk is categorical: colour comes from the nearest valid cell (blending two levels would
 *   invent a colour that means a third). Wind/rain/snow are bilinearly interpolated.
 * - Alpha follows the bilinear coverage of valid cells, so the corridor edge is feathered.
 * - Colour is a 256-entry lookup table indexed by the payload byte: one read per pixel.
 */
import type { HeatmapLayer, HeatmapPayload } from '../../app/types'
import { RISK_LEVELS, RISK_RGB, hexToRgb, type RGB } from '../../lib/risk'

export type Grid = HeatmapPayload['grid']

export interface FrameGeometry {
  width: number
  height: number
  /** [west, south, east, north] of the image: cell edges, half a step beyond the centres */
  bounds: [number, number, number, number]
  /** latitude at the centre of each pixel row (north first) */
  rowLat: Float64Array
  /** longitude at the centre of each pixel column */
  colLon: Float64Array
}

export function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

const RAD = Math.PI / 180
export const mercatorY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2))
export const latFromMercatorY = (y: number) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD

export function frameGeometry(grid: Grid, maxWidth = 256): FrameGeometry {
  const half = grid.step / 2
  const west = grid.west - half
  const east = grid.east + half
  const south = grid.south - half
  const north = grid.north + half
  const yS = mercatorY(south)
  const yN = mercatorY(north)
  const width = Math.max(16, Math.min(maxWidth, grid.nx * 16))
  const height = Math.max(
    16,
    Math.min(512, Math.round((width * (yN - yS)) / ((east - west) * RAD))),
  )
  const rowLat = new Float64Array(height)
  for (let py = 0; py < height; py++)
    rowLat[py] = latFromMercatorY(yN - ((py + 0.5) / height) * (yN - yS))
  const colLon = new Float64Array(width)
  for (let px = 0; px < width; px++) colLon[px] = west + ((px + 0.5) / width) * (east - west)
  return { width, height, bounds: [west, south, east, north], rowLat, colLon }
}

// --- colour ramps -----------------------------------------------------------------------------

function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

/** One-hue sequential ramp light -> dark, transparent near zero. */
function sequentialLut(
  light: string,
  dark: string,
  {
    full,
    fadeFrom,
    fadeTo,
    curve,
  }: { full: number; fadeFrom: number; fadeTo: number; curve: number },
): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 4)
  const a = hexToRgb(light)
  const b = hexToRgb(dark)
  for (let v = 0; v < 255; v++) {
    const t = Math.min(1, v / full) ** curve
    const [r, g, bl] = mix(a, b, t)
    // Linear fade-in from fadeFrom (clear) to fadeTo (opaque).
    const alpha = Math.min(1, Math.max(0, (v - fadeFrom) / (fadeTo - fadeFrom)))
    lut.set([r, g, bl, Math.round(alpha * 255)], v * 4)
  }
  return lut // 255 (no data) stays transparent
}

const LOW_RISK_ALPHA = 90

const RAMPS: Record<Exclude<HeatmapLayer, 'risk'>, { light: string; dark: string }> = {
  wind: { light: '#c9ecea', dark: '#0d5560' }, // teal: separates from the grey basemap
  rain: { light: '#b6d5f8', dark: '#0e3d7e' }, // blue
  snow: { light: '#e4dcf4', dark: '#45237a' }, // violet
}

export function buildLut(layer: HeatmapLayer): Uint8ClampedArray {
  switch (layer) {
    case 'risk': {
      // Low is the normal state: a faint wash, so colour draws the eye only where risk rises.
      const lut = new Uint8ClampedArray(256 * 4)
      for (const level of RISK_LEVELS)
        lut.set([...RISK_RGB[level], level === 0 ? LOW_RISK_ALPHA : 255], level * 4)
      return lut
    }
    case 'wind': // byte = mph; calm air stays clear, full colour by 60 mph
      return sequentialLut(RAMPS.wind.light, RAMPS.wind.dark, {
        full: 60,
        fadeFrom: 6,
        fadeTo: 15,
        curve: 1,
      })
    case 'rain': // byte = hundredths of in/hr; sqrt so light rain is visible, full by 1 in/hr
      return sequentialLut(RAMPS.rain.light, RAMPS.rain.dark, {
        full: 100,
        fadeFrom: 0,
        fadeTo: 5,
        curve: 0.5,
      })
    case 'snow': // byte = tenths of in/hr; full by 3 in/hr
      return sequentialLut(RAMPS.snow.light, RAMPS.snow.dark, {
        full: 30,
        fadeFrom: 0,
        fadeTo: 2,
        curve: 0.5,
      })
  }
}

// --- rendering --------------------------------------------------------------------------------

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

type Path = [number, number][]

const KM_PER_DEG_LAT = 110.57
const KM_PER_DEG_LON_AT_EQUATOR = 111.32
const KM_PER_MI = 1.609344

/** Keep a vertex every ``minKm`` (plus the last): plenty for a 30-mile-wide tube. */
function decimate(path: Path, kx: number, minKm: number): Path {
  const out: Path = []
  for (const p of path) {
    const last = out[out.length - 1]
    if (!last || Math.hypot((p[0] - last[0]) * kx, (p[1] - last[1]) * KM_PER_DEG_LAT) >= minKm)
      out.push(p)
  }
  const end = path[path.length - 1]
  if (end && out[out.length - 1] !== end) out.push(end)
  return out
}

/**
 * Per-pixel alpha for the corridor: 1 within the buffer around any route, fading to 0 over the
 * outer 18% of it. Distance is computed on a coarse lattice and interpolated (a distance field is
 * smooth, so this is accurate), then shaped with a smoothstep. Replaces the blocky cell outline.
 */
export function tubeAlpha(
  geom: FrameGeometry,
  paths: Path[],
  bufferMi: number,
  coarse = 4,
): Float32Array {
  const { width, height, rowLat, colLon } = geom
  const midLat = (geom.bounds[1] + geom.bounds[3]) / 2
  const kx = KM_PER_DEG_LON_AT_EQUATOR * Math.cos((midLat * Math.PI) / 180) // km per deg lon
  const radius = bufferMi * KM_PER_MI
  const segs: number[] = [] // x1, y1, x2, y2 in km
  for (const path of paths) {
    const pts = decimate(path, kx, 3)
    for (let i = 1; i < pts.length; i++) {
      segs.push(
        pts[i - 1]![0] * kx,
        pts[i - 1]![1] * KM_PER_DEG_LAT,
        pts[i]![0] * kx,
        pts[i]![1] * KM_PER_DEG_LAT,
      )
    }
  }
  const distance = (x: number, y: number) => {
    let best = Infinity
    for (let i = 0; i < segs.length; i += 4) {
      const x1 = segs[i]!,
        y1 = segs[i + 1]!,
        dx = segs[i + 2]! - x1,
        dy = segs[i + 3]! - y1
      const len2 = dx * dx + dy * dy
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / len2)) : 0
      const ex = x1 + t * dx - x,
        ey = y1 + t * dy - y
      const d2 = ex * ex + ey * ey
      if (d2 < best) best = d2
    }
    return Math.sqrt(best)
  }

  const cw = Math.ceil((width - 1) / coarse) + 1
  const ch = Math.ceil((height - 1) / coarse) + 1
  const coarseD = new Float32Array(cw * ch)
  for (let j = 0; j < ch; j++) {
    const y = rowLat[Math.min(height - 1, j * coarse)]! * KM_PER_DEG_LAT
    for (let i = 0; i < cw; i++)
      coarseD[j * cw + i] = distance(colLon[Math.min(width - 1, i * coarse)]! * kx, y)
  }

  const alpha = new Float32Array(width * height)
  const inner = radius * 0.82
  for (let py = 0; py < height; py++) {
    const gy = Math.min(ch - 1, py / coarse)
    const j0 = Math.min(ch - 2, Math.floor(gy))
    const fy = ch > 1 ? gy - j0 : 0
    for (let px = 0; px < width; px++) {
      const gx = Math.min(cw - 1, px / coarse)
      const i0 = Math.min(cw - 2, Math.floor(gx))
      const fx = cw > 1 ? gx - i0 : 0
      const at = (i: number, j: number) => coarseD[Math.max(0, j) * cw + Math.max(0, i)]!
      const d =
        (at(i0, j0) * (1 - fx) + at(i0 + 1, j0) * fx) * (1 - fy) +
        (at(i0, j0 + 1) * (1 - fx) + at(i0 + 1, j0 + 1) * fx) * fy
      alpha[py * width + px] = 1 - smoothstep(inner, radius, d)
    }
  }
  return alpha
}

/**
 * Largest quantised value inside the corridor over all hours, or -1 if no cell has data.
 * 0 means the layer is forecast to be zero everywhere (a dry corridor for rain or snow), which
 * the UI says in words: an empty map alone can't be told apart from a layer that failed.
 */
export function layerPeak(
  mask: Uint8Array,
  values: Uint8Array,
  cells: number,
  noData: number,
): number {
  let peak = -1
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!
    if (v !== noData && mask[i % cells] === 1 && v > peak) peak = v
  }
  return peak
}

/**
 * Render one hour into ``out`` (width * height * 4 RGBA). ``values`` is the full
 * [hour][row][column] byte array; ``mask`` is one byte per cell. With ``tube`` (see tubeAlpha)
 * the corridor outline comes from distance to the routes; cells only supply values, and edge
 * pixels with no valid neighbour borrow the nearest valid cell within two steps.
 */
export function renderFrame(
  geom: FrameGeometry,
  grid: Grid,
  mask: Uint8Array,
  values: Uint8Array,
  hour: number,
  lut: Uint8ClampedArray,
  categorical: boolean,
  noData: number,
  out: Uint8ClampedArray,
  tube?: Float32Array,
): void {
  const { nx, ny, step, west, north } = grid
  const base = hour * nx * ny
  const valid = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= nx || y >= ny) return false
    const i = y * nx + x
    return mask[i] === 1 && values[base + i] !== noData
  }

  for (let py = 0; py < geom.height; py++) {
    const gy = (north - geom.rowLat[py]!) / step
    const y0 = Math.floor(gy)
    const fy = gy - y0
    for (let px = 0; px < geom.width; px++) {
      const gx = (geom.colLon[px]! - west) / step
      const x0 = Math.floor(gx)
      const fx = gx - x0
      const p = py * geom.width + px
      const o = p * 4
      const edge = tube ? tube[p]! : 1
      if (edge <= 0) {
        out[o + 3] = 0
        continue
      }
      if (categorical) {
        // A risk level is a claim about one cell. If the nearest in-corridor cell has no forecast,
        // leave a hole instead of borrowing a neighbour's level: Unknown is never shown as Low.
        const cx = Math.round(gx)
        const cy = Math.round(gy)
        const i = cy * nx + cx
        if (
          cx >= 0 &&
          cy >= 0 &&
          cx < nx &&
          cy < ny &&
          mask[i] === 1 &&
          values[base + i] === noData
        ) {
          out[o + 3] = 0
          continue
        }
      }

      let wsum = 0
      let acc = 0
      let bestW = -1
      let bestV = 0
      for (let k = 0; k < 4; k++) {
        const x = x0 + (k & 1)
        const y = y0 + (k >> 1)
        if (!valid(x, y)) continue
        const w = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy)
        const v = values[base + y * nx + x]!
        wsum += w
        acc += w * v
        if (w > bestW) {
          bestW = w
          bestV = v
        }
      }
      let v: number
      let coverage: number
      if (tube) {
        if (wsum > 0) v = categorical ? bestV : Math.round(acc / wsum)
        else {
          const near = nearestValid(Math.round(gx), Math.round(gy), nx, valid)
          if (near < 0) {
            out[o + 3] = 0
            continue
          }
          v = values[base + near]!
        }
        coverage = edge
      } else {
        if (wsum < 0.2) {
          out[o + 3] = 0
          continue
        }
        v = categorical ? bestV : Math.round(acc / wsum)
        coverage = smoothstep(0.2, 0.6, wsum)
      }
      const l = v * 4
      out[o] = lut[l]!
      out[o + 1] = lut[l + 1]!
      out[o + 2] = lut[l + 2]!
      out[o + 3] = lut[l + 3]! * coverage
    }
  }
}

/** Index of the closest valid cell within two steps of (cx, cy), or -1. */
function nearestValid(
  cx: number,
  cy: number,
  nx: number,
  valid: (x: number, y: number) => boolean,
): number {
  let best = -1
  let bestD = Infinity
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const d = dx * dx + dy * dy
      if (d < bestD && valid(cx + dx, cy + dy)) {
        bestD = d
        best = (cy + dy) * nx + (cx + dx)
      }
    }
  }
  return best
}

// --- legend -----------------------------------------------------------------------------------

/** Value range each continuous ramp spans (payload byte = value * scale). */
export const LEGEND_RANGE: Record<Exclude<HeatmapLayer, 'risk'>, { max: number; unit: string }> = {
  wind: { max: 60, unit: 'mph' },
  rain: { max: 1, unit: 'in/hr' },
  snow: { max: 3, unit: 'in/hr' },
}

/**
 * CSS gradient for a continuous layer, linear in value, showing each colour as it appears on the
 * map: LUT colour at the layer's opacity over a light basemap.
 */
export function legendGradient(
  layer: Exclude<HeatmapLayer, 'risk'>,
  scale: number,
  opacity: number,
  steps = 16,
): string {
  const lut = buildLut(layer)
  const { max } = LEGEND_RANGE[layer]
  const stops: string[] = []
  for (let i = 0; i <= steps; i++) {
    const byte = Math.min(254, Math.round((i / steps) * max * scale))
    const a = (lut[byte * 4 + 3]! / 255) * opacity
    const channel = (k: number) => Math.round(lut[byte * 4 + k]! * a + 255 * (1 - a))
    stops.push(
      `rgb(${channel(0)}, ${channel(1)}, ${channel(2)}) ${((i / steps) * 100).toFixed(1)}%`,
    )
  }
  return `linear-gradient(to right, ${stops.join(', ')})`
}
