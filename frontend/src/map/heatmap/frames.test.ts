import { describe, expect, it } from 'vitest'

import { RISK_RGB } from '../../lib/risk'
import {
  buildLut,
  decodeBase64,
  frameGeometry,
  latFromMercatorY,
  layerPeak,
  mercatorY,
  renderFrame,
  tubeAlpha,
  type Grid,
} from './frames'

// 3 x 2 grid of cell centres, 1 degree apart, rows north -> south.
const grid: Grid = {
  west: -100,
  north: 40,
  east: -98,
  south: 39,
  step: 1,
  nx: 3,
  ny: 2,
  rows: 'north_to_south',
}

function render(
  values: number[],
  mask: number[],
  categorical: boolean,
  layer: 'risk' | 'wind' = 'risk',
) {
  const geom = frameGeometry(grid, 48)
  const out = new Uint8ClampedArray(geom.width * geom.height * 4)
  renderFrame(
    geom,
    grid,
    Uint8Array.from(mask),
    Uint8Array.from(values),
    0,
    buildLut(layer),
    categorical,
    255,
    out,
  )
  const pixel = (lon: number, lat: number) => {
    const px = Math.floor(((lon - geom.bounds[0]) / (geom.bounds[2] - geom.bounds[0])) * geom.width)
    let py = 0
    while (py < geom.height - 1 && geom.rowLat[py + 1]! >= lat) py++
    const o = (py * geom.width + px) * 4
    return Array.from(out.slice(o, o + 4))
  }
  return { geom, pixel }
}

describe('heatmap frames', () => {
  it('decodes base64 bytes', () => {
    expect(Array.from(decodeBase64('AAEC/w=='))).toEqual([0, 1, 2, 255])
  })

  it('round-trips Web-Mercator Y', () => {
    for (const lat of [-60, 0, 33.5, 70])
      expect(latFromMercatorY(mercatorY(lat))).toBeCloseTo(lat, 9)
  })

  it('covers the grid out to the cell edges and spaces rows evenly in Mercator Y', () => {
    const geom = frameGeometry(grid, 48)
    expect(geom.bounds).toEqual([-100.5, 38.5, -97.5, 40.5])
    const ys = Array.from(geom.rowLat, mercatorY)
    const gaps = ys.slice(1).map((y, i) => ys[i]! - y)
    for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0]!, 9)
    expect(geom.rowLat[0]!).toBeLessThan(40.5)
    expect(geom.rowLat[geom.height - 1]!).toBeGreaterThan(38.5)
  })

  it('paints risk with the nearest cell colour, never a blend', () => {
    const { pixel } = render([0, 0, 3, 0, 0, 3], [1, 1, 1, 1, 1, 1], true)
    expect(pixel(-99.9, 39.5).slice(0, 3)).toEqual(RISK_RGB[0])
    expect(pixel(-98.1, 39.5).slice(0, 3)).toEqual(RISK_RGB[3])
    // Halfway between a Low and a Severe cell: one of the two colours, not a mixture.
    const between = pixel(-98.55, 39.5).slice(0, 3)
    expect([RISK_RGB[0], RISK_RGB[3]]).toContainEqual(between)
  })

  it('leaves masked and no-data cells transparent', () => {
    const { pixel } = render([2, 2, 255, 2, 2, 255], [1, 1, 0, 1, 1, 0], true)
    expect(pixel(-98, 39.5)[3]).toBe(0)
    expect(pixel(-100, 39.5)[3]).toBe(255)
  })

  it('interpolates continuous layers between cells', () => {
    const { pixel } = render([20, 40, 60, 20, 40, 60], [1, 1, 1, 1, 1, 1], false, 'wind')
    const lut = buildLut('wind')
    const at = (v: number) => Array.from(lut.slice(v * 4, v * 4 + 3))
    // Halfway between the 20 and 40 mph cells (pixel centres sit within 0.05 deg of -99.5).
    const shades = [28, 29, 30, 31, 32].map(at)
    expect(shades).toContainEqual(pixel(-99.5, 39.5).slice(0, 3))
  })

  it('keeps calm wind transparent so the basemap shows through', () => {
    const lut = buildLut('wind')
    expect(lut[5 * 4 + 3]).toBe(0)
    expect(lut[40 * 4 + 3]).toBe(255)
    expect(lut[255 * 4 + 3]).toBe(0)
  })

  it('outlines the corridor by distance to the routes, with a feathered edge', () => {
    // A route along latitude 39.5 across the grid; 30-mile buffer is about 0.43 deg of latitude.
    const geom = frameGeometry(grid, 48)
    const alpha = tubeAlpha(
      geom,
      [
        [
          [-100.5, 39.5],
          [-97.5, 39.5],
        ],
      ],
      30,
    )
    const at = (lat: number) => {
      let py = 0
      while (py < geom.height - 1 && geom.rowLat[py + 1]! >= lat) py++
      return alpha[py * geom.width + Math.floor(geom.width / 2)]!
    }
    expect(at(39.5)).toBeCloseTo(1)
    expect(at(39.75)).toBeCloseTo(1) // 17 mi out: inside the solid core
    expect(at(39.88)).toBeGreaterThan(0) // ~27 mi out: in the feathered rim (outer 18%)
    expect(at(39.88)).toBeLessThan(1)
    expect(at(40.2)).toBe(0) // 48 mi out: outside
  })

  it('fills edge pixels from the nearest valid cell when the tube reaches past the cell centres', () => {
    const geom = frameGeometry(grid, 48)
    const out = new Uint8ClampedArray(geom.width * geom.height * 4)
    const tube = new Float32Array(geom.width * geom.height).fill(1)
    // Only the middle-top cell is valid; every pixel inside the tube still gets its colour.
    renderFrame(
      geom,
      grid,
      Uint8Array.from([0, 1, 0, 0, 0, 0]),
      Uint8Array.from([0, 2, 0, 0, 0, 0]),
      0,
      buildLut('risk'),
      true,
      255,
      out,
      tube,
    )
    const corner = Array.from(out.slice(0, 4))
    expect(corner.slice(0, 3)).toEqual(RISK_RGB[2])
    expect(corner[3]).toBe(255)
  })

  it('never paints a missing risk cell with a neighbour level, even inside the tube', () => {
    const geom = frameGeometry(grid, 48)
    const out = new Uint8ClampedArray(geom.width * geom.height * 4)
    const tube = new Float32Array(geom.width * geom.height).fill(1)
    // Every cell is in the corridor; the top-left one has no forecast, its neighbours are Low.
    renderFrame(
      geom,
      grid,
      Uint8Array.from([1, 1, 1, 1, 1, 1]),
      Uint8Array.from([255, 0, 0, 0, 0, 0]),
      0,
      buildLut('risk'),
      true,
      255,
      out,
      tube,
    )
    expect(out[3]).toBe(0) // top-left pixel: a hole, not a faint Low wash
    const lowPixel = (geom.height - 1) * geom.width * 4 + 3 // bottom-left, over a Low cell
    expect(out[lowPixel]).toBeGreaterThan(0)
  })

  it('finds the corridor peak, ignoring cells outside the mask and missing data', () => {
    const NO_DATA = 255
    const mask = Uint8Array.from([1, 1, 0]) // 3 cells; the third is outside the corridor
    // two hours: the 200 sits outside the mask, the 255s are missing data
    const values = Uint8Array.from([0, 3, 200, NO_DATA, 7, 200])
    expect(layerPeak(mask, values, 3, NO_DATA)).toBe(7)
    expect(layerPeak(mask, Uint8Array.from([0, 0, 9, 0, 0, 9]), 3, NO_DATA)).toBe(0)
    expect(
      layerPeak(mask, Uint8Array.from([NO_DATA, NO_DATA, 0, NO_DATA, NO_DATA, 0]), 3, NO_DATA),
    ).toBe(-1)
  })

  it('paints Low as a faint wash and elevated levels at full strength', () => {
    const lut = buildLut('risk')
    const alphaOf = (level: number) => lut[level * 4 + 3] // RGBA entries
    expect(alphaOf(0)).toBeLessThan(100)
    expect(alphaOf(2)).toBe(255)
  })
})
