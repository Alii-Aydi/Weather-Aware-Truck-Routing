import type { Checkpoint, RiskLevel, Route } from '../app/types'
import {
  cumulativeMiles,
  interpolateKnots,
  positionAtMile,
  slicePath,
  type LonLat,
} from '../lib/geo'
import { decodePolyline } from '../lib/polyline'

export interface RiskSegment {
  routeId: number
  path: LonLat[]
  level: RiskLevel | null
  checkpoint: Checkpoint
}

export interface RouteGeometry {
  route: Route
  path: LonLat[]
  cum: Float64Array
  /** one stretch per checkpoint: the miles it "owns" (midpoint to midpoint), as the backend scores them */
  segments: RiskSegment[]
  /** mile where each segment ends (sorted), for looking up the risk at a mile */
  segmentEnds: number[]
}

export function routeGeometry(route: Route): RouteGeometry {
  const path = decodePolyline(route.polyline)
  const cum = cumulativeMiles(path, route.distance_mi)
  const cps = [...route.checkpoints].sort((a, b) => a.mile - b.mile)
  const segmentEnds: number[] = []
  const segments: RiskSegment[] = cps.map((cp, i) => {
    const from = i === 0 ? 0 : (cps[i - 1]!.mile + cp.mile) / 2
    const to = i === cps.length - 1 ? route.distance_mi : (cp.mile + cps[i + 1]!.mile) / 2
    segmentEnds.push(to)
    return {
      routeId: route.id,
      path: slicePath(path, cum, from, to),
      level: cp.level,
      checkpoint: cp,
    }
  })
  return { route, path, cum, segments, segmentEnds }
}

/** The checkpoint whose stretch contains ``mile``. */
export function segmentAt(geom: RouteGeometry, mile: number): RiskSegment | undefined {
  const i = geom.segmentEnds.findIndex((end) => mile <= end)
  return geom.segments[i === -1 ? geom.segments.length - 1 : i]
}

/** Mile reached ``hours`` after departure (holds still during rest stops, stays at the end). */
export function mileAt(route: Route, hours: number): number {
  return interpolateKnots(route.progress, hours * 3600)
}

export function truckPosition(geom: RouteGeometry, hours: number): LonLat {
  return positionAtMile(geom.path, geom.cum, mileAt(geom.route, hours))
}

/** "A" from "Route A"; falls back to the 1-based index. */
export function routeLetter(route: Route): string {
  const match = /([A-Z])$/.exec(route.label)
  return match?.[1] ?? String(route.index + 1)
}

/** Zone of the checkpoint nearest a mile: a rest stop's local time is where the truck is. */
export function nearestTz(checkpoints: Checkpoint[], mile: number): string {
  let best = checkpoints[0]
  for (const cp of checkpoints)
    if (Math.abs(cp.mile - mile) < Math.abs(best!.mile - mile)) best = cp
  return best?.tz ?? 'UTC'
}
