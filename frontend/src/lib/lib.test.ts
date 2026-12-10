import { describe, expect, it } from 'vitest'

import {
  boundsOf,
  coordinateLabel,
  cumulativeMiles,
  haversineMi,
  interpolateKnots,
  pinPoint,
  positionAtMile,
  slicePath,
  type LonLat,
} from './geo'
import { decodePolyline } from './polyline'
import { hexToRgb, riskHex, riskLabel } from './risk'
import {
  formatDuration,
  formatElapsed,
  formatLocal,
  formatShort,
  localInputValue,
  zoneName,
} from './time'
import { formatRain, formatRiskMiles, formatWind } from './units'

describe('polyline', () => {
  it('decodes the reference vector to [lon, lat]', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      [-120.2, 38.5],
      [-120.95, 40.7],
      [-126.453, 43.252],
    ])
  })

  it('decodes an empty string to no points', () => {
    expect(decodePolyline('')).toEqual([])
  })
})

describe('geo', () => {
  const path: LonLat[] = [
    [0, 0],
    [1, 0],
    [1, 1],
  ]

  it('measures great-circle miles', () => {
    expect(haversineMi([0, 0], [0, 1])).toBeCloseTo(69.09, 1)
  })

  it('rescales cumulative miles to the reported length', () => {
    const cum = cumulativeMiles(path, 100)
    expect(cum[0]).toBe(0)
    expect(cum[2]).toBeCloseTo(100)
    expect(cum[1]).toBeCloseTo(50, 0)
  })

  it('interpolates positions and clamps to the ends', () => {
    const cum = Float64Array.from([0, 10, 20])
    expect(positionAtMile(path, cum, 5)).toEqual([0.5, 0])
    expect(positionAtMile(path, cum, 15)).toEqual([1, 0.5])
    expect(positionAtMile(path, cum, -1)).toEqual([0, 0])
    expect(positionAtMile(path, cum, 99)).toEqual([1, 1])
  })

  it('slices a path between mile marks', () => {
    const cum = Float64Array.from([0, 10, 20])
    expect(slicePath(path, cum, 5, 15)).toEqual([
      [0.5, 0],
      [1, 0],
      [1, 0.5],
    ])
  })

  it('interpolates progress knots and holds during stops', () => {
    const knots: [number, number][] = [
      [0, 0],
      [100, 50],
      [200, 50], // stopped
      [300, 100],
    ]
    expect(interpolateKnots(knots, 50)).toBe(25)
    expect(interpolateKnots(knots, 150)).toBe(50)
    expect(interpolateKnots(knots, 250)).toBe(75)
    expect(interpolateKnots(knots, 999)).toBe(100)
    expect(interpolateKnots([], 1)).toBe(0)
  })

  it('computes bounds over several paths', () => {
    expect(boundsOf([path, [[-2, 3]]])).toEqual([
      [-2, 0],
      [1, 3],
    ])
  })
})

describe('time', () => {
  const instant = '2026-12-08T20:05:00Z'

  it('formats in the zone where the moment happens', () => {
    expect(formatLocal(instant, 'America/Chicago')).toBe('Tue, Dec 8, 2:05 PM CST')
    expect(formatLocal(instant, 'America/Denver', false)).toBe('1:05 PM MST')
    expect(formatShort(instant, 'America/Chicago')).toBe('Tue 2:05 PM CST')
    expect(zoneName('America/Chicago', new Date(instant))).toBe('Central Standard Time')
  })

  it('formats durations and elapsed time', () => {
    expect(formatDuration(18 * 60)).toBe('18 min')
    expect(formatDuration(65 * 60)).toBe('1 h 05 min')
    expect(formatElapsed(0)).toBe('T+0')
    expect(formatElapsed(45 * 60)).toBe('T+45m')
    expect(formatElapsed(5 * 3600)).toBe('T+5h')
    expect(formatElapsed(5 * 3600 + 20 * 60)).toBe('T+5h20')
  })

  it('builds a datetime-local value for a zone', () => {
    expect(localInputValue(new Date(instant), 'America/Chicago')).toBe('2026-12-08T14:05')
  })
})

describe('risk & units', () => {
  it('maps levels to labels and colours, unknown included', () => {
    expect(riskLabel(3)).toBe('Severe')
    expect(riskLabel(null)).toBe('Unknown')
    expect(riskHex(0)).toBe('#1a9873')
    expect(hexToRgb('#1a9873')).toEqual([26, 152, 115])
  })

  it('formats measurements', () => {
    expect(formatWind(38)).toBe('38.0 mph')
    expect(formatWind(null)).toBe('—')
    expect(formatRain(0.1)).toBe('0.10 in/hr')
    expect(formatRiskMiles(0)).toBe('0 mi')
    expect(formatRiskMiles(4.25)).toBe('4.3 mi')
    expect(formatRiskMiles(34.4)).toBe('34 mi')
  })
})

describe('map pins', () => {
  it('rounds to about a metre and wraps longitude into [-180, 180]', () => {
    expect(pinPoint(-101.8000049, 35.2000051)).toEqual({ lat: 35.20001, lon: -101.8 })
    expect(pinPoint(258.2, 35.2)).toEqual({ lat: 35.2, lon: -101.8 })
    expect(pinPoint(-461.8, 35.2)).toEqual({ lat: 35.2, lon: -101.8 })
    expect(pinPoint(180, 0).lon).toBe(-180)
    expect(Object.is(pinPoint(-0.000001, 0).lon, -0)).toBe(false)
  })

  it('labels a pin by its coordinates, like the API fallback', () => {
    expect(coordinateLabel(35.2, -101.8)).toBe('35.2000, -101.8000')
  })
})
