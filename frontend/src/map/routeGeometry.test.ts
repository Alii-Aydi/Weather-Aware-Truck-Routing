import { describe, expect, it } from 'vitest'

import type { Checkpoint, Route } from '../app/types'
import { crossfade } from '../app/timeStore'
import { visibleTrucks } from './layers'
import { mileAt, routeGeometry, routeLetter, segmentAt, truckPosition } from './routeGeometry'

function checkpoint(seq: number, mile: number, level: Checkpoint['level']): Checkpoint {
  return {
    seq,
    kind: seq === 0 ? 'origin' : 'sample',
    mile,
    owned_mi: 0,
    lat: 0,
    lon: 0,
    eta_utc: '2026-12-08T12:00:00Z',
    tz: 'UTC',
    wind_mph: 10,
    gust_mph: 15,
    rain_in_hr: 0,
    snow_in_hr: 0,
    level,
    level_label: '',
    deciding: [],
    reason: '',
  }
}

// Straight line along the equator, 0 -> 1 degree east (about 69 miles; rescaled to 100).
const route = {
  id: 7,
  index: 0,
  label: 'Route A',
  polyline: '???_ibE', // (lat 0, lon 0) -> (lat 0, lon 1)
  distance_mi: 100,
  progress: [
    [0, 0],
    [3600, 50],
    [5400, 50], // 30-min break
    [9000, 100],
  ],
  checkpoints: [checkpoint(0, 0, 0), checkpoint(1, 50, 3), checkpoint(2, 100, null)],
} as unknown as Route

describe('route geometry', () => {
  const geom = routeGeometry(route)

  it('decodes the path and rescales miles to the reported length', () => {
    expect(geom.path).toEqual([
      [0, 0],
      [1, 0],
    ])
    expect(geom.cum[1]).toBeCloseTo(100)
  })

  it('gives each checkpoint the stretch between the midpoints to its neighbours', () => {
    const spans = geom.segments.map((s) => [s.path[0]![0], s.path[s.path.length - 1]![0], s.level])
    expect(spans).toEqual([
      [0, 0.25, 0],
      [0.25, 0.75, 3],
      [0.75, 1, null],
    ])
  })

  it('moves the truck along its progress knots and holds it during rest stops', () => {
    expect(mileAt(route, 0.5)).toBe(25)
    expect(mileAt(route, 1.25)).toBe(50)
    expect(mileAt(route, 2)).toBe(75)
    expect(mileAt(route, 9)).toBe(100)
    expect(truckPosition(geom, 1.25)[0]).toBeCloseTo(0.5)
  })

  it('finds the checkpoint that owns a mile', () => {
    expect(segmentAt(geom, 10)?.level).toBe(0)
    expect(segmentAt(geom, 25)?.level).toBe(0)
    expect(segmentAt(geom, 26)?.level).toBe(3)
    expect(segmentAt(geom, 99)?.level).toBeNull()
  })

  it('reads the route letter', () => {
    expect(routeLetter(route)).toBe('A')
    expect(routeLetter({ ...route, label: 'Alternative', index: 2 })).toBe('3')
  })
})

describe('crossfade', () => {
  // Stacked result: over*C1 + (1-over)*(under*C0 + (1-under)*M); coefficients must match a lerp.
  const stacked = (base: number, t: number) => {
    const { under, over } = crossfade(base, t)
    return { c1: over, c0: (1 - over) * under, map: (1 - over) * (1 - under) }
  }

  it.each([0, 0.25, 0.5, 0.9, 1])('blends two frames exactly at t=%s', (t) => {
    const { c0, c1, map } = stacked(0.6, t)
    expect(c1).toBeCloseTo(0.6 * t)
    expect(c0).toBeCloseTo(0.6 * (1 - t))
    expect(map).toBeCloseTo(0.4)
  })
})

describe('visible trucks', () => {
  const other = { ...route, id: 8, label: 'Route B', rank: 2 } as unknown as Route
  const geoms = [routeGeometry({ ...route, rank: 1 } as Route), routeGeometry(other)]

  it('shows one marker where trucks share a spot, preferring the selected route', () => {
    const shown = visibleTrucks(geoms, 0, 8, 6)
    expect(shown.map((t) => t.geom.route.label)).toEqual(['Route B'])
  })

  it('shows every truck once they are apart on screen, selected drawn last', () => {
    const apart = [
      geoms[0]!,
      routeGeometry({
        ...other,
        progress: [
          [0, 0],
          [9000, 1],
        ],
      } as unknown as Route),
    ]
    const shown = visibleTrucks(apart, 2, 7, 9)
    expect(shown.map((t) => t.geom.route.label)).toEqual(['Route B', 'Route A'])
  })
})
