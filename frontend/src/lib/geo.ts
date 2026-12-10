/** Geometry along a decoded route path ([lon, lat] points), measured in miles. */

export type LonLat = [number, number]

const EARTH_RADIUS_MI = 3958.7613

export function haversineMi([lon1, lat1]: LonLat, [lon2, lat2]: LonLat): number {
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLon = (lon2 - lon1) * toRad
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_MI * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Cumulative miles per vertex, stretched so the last value equals the route's reported length.
 * The display polyline is simplified, so its raw length runs slightly short; rescaling keeps
 * checkpoint miles and truck positions consistent with the API.
 */
export function cumulativeMiles(path: LonLat[], totalMi: number): Float64Array {
  const out = new Float64Array(path.length)
  for (let i = 1; i < path.length; i++) out[i] = out[i - 1]! + haversineMi(path[i - 1]!, path[i]!)
  const measured = out[path.length - 1] ?? 0
  if (measured > 0) {
    const k = totalMi / measured
    for (let i = 0; i < out.length; i++) out[i]! *= k
  }
  return out
}

/** Index i with cum[i] <= mile < cum[i + 1] (binary search; clamped). */
function segmentIndex(cum: Float64Array, mile: number): number {
  let lo = 0
  let hi = cum.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid]! <= mile) lo = mid
    else hi = mid
  }
  return lo
}

export function positionAtMile(path: LonLat[], cum: Float64Array, mile: number): LonLat {
  if (path.length === 0) return [0, 0]
  if (mile <= 0) return path[0]!
  const last = path.length - 1
  if (mile >= cum[last]!) return path[last]!
  const i = segmentIndex(cum, mile)
  const span = cum[i + 1]! - cum[i]!
  const t = span > 0 ? (mile - cum[i]!) / span : 0
  const [x1, y1] = path[i]!
  const [x2, y2] = path[i + 1]!
  return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]
}

/** The part of the path between two mile marks, with interpolated end points. */
export function slicePath(
  path: LonLat[],
  cum: Float64Array,
  fromMi: number,
  toMi: number,
): LonLat[] {
  const out: LonLat[] = [positionAtMile(path, cum, fromMi)]
  for (let i = 0; i < path.length; i++) {
    if (cum[i]! > fromMi && cum[i]! < toMi) out.push(path[i]!)
  }
  out.push(positionAtMile(path, cum, toMi))
  return out
}

/** Piecewise-linear lookup in [x, y] knots sorted by x (clamped to the ends). */
export function interpolateKnots(knots: [number, number][], x: number): number {
  if (knots.length === 0) return 0
  const first = knots[0]!
  const last = knots[knots.length - 1]!
  if (x <= first[0]) return first[1]
  if (x >= last[0]) return last[1]
  let lo = 0
  let hi = knots.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (knots[mid]![0] <= x) lo = mid
    else hi = mid
  }
  const [x1, y1] = knots[lo]!
  const [x2, y2] = knots[hi]!
  return x2 === x1 ? y2 : y1 + ((y2 - y1) * (x - x1)) / (x2 - x1)
}

export function boundsOf(paths: LonLat[][]): [LonLat, LonLat] {
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity
  for (const path of paths) {
    for (const [lon, lat] of path) {
      if (lon < west) west = lon
      if (lon > east) east = lon
      if (lat < south) south = lat
      if (lat > north) north = lat
    }
  }
  return [
    [west, south],
    [east, north],
  ]
}

/** A map click as an API endpoint: rounded to 5 decimals (about 1 m), longitude wrapped into
 * [-180, 180] (MapLibre reports e.g. 200 after panning across the antimeridian). */
export function pinPoint(lon: number, lat: number): { lat: number; lon: number } {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180
  const round = (value: number) => Math.round(value * 1e5) / 1e5 || 0 // no "-0"
  return { lat: round(lat), lon: round(wrapped) }
}

/** Label for a pin before (or without) its address. Matches the API's own fallback label. */
export function coordinateLabel(lat: number, lon: number): string {
  return `${lat.toFixed(4)}, ${lon.toFixed(4)}`
}
