/** Google encoded polyline (precision 5), as produced by backend/domain/geo.py. Returns [lon, lat]. */
export function decodePolyline(encoded: string, precision = 5): [number, number][] {
  const factor = 10 ** precision
  const points: [number, number][] = []
  let index = 0
  let lat = 0
  let lon = 0
  while (index < encoded.length) {
    for (let coord = 0; coord < 2; coord++) {
      let shift = 0
      let result = 0
      let byte: number
      do {
        byte = encoded.charCodeAt(index++) - 63
        result |= (byte & 0x1f) << shift
        shift += 5
      } while (byte >= 0x20)
      const delta = result & 1 ? ~(result >> 1) : result >> 1
      if (coord === 0) lat += delta
      else lon += delta
    }
    points.push([lon / factor, lat / factor])
  }
  return points
}
