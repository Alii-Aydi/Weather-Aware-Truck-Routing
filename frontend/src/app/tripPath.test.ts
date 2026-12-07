import { describe, expect, it } from 'vitest'

import { pathForTrip, tripIdFromPath } from './tripPath'

describe('trip paths', () => {
  const id = '279408b5-9537-44e4-bcf4-2dc3c9a7cd80'

  it('reads a trip id from /trip/<uuid>, with or without a trailing slash', () => {
    expect(tripIdFromPath(`/trip/${id}`)).toBe(id)
    expect(tripIdFromPath(`/trip/${id}/`)).toBe(id)
  })

  it('ignores anything else', () => {
    expect(tripIdFromPath('/')).toBeNull()
    expect(tripIdFromPath('/trip/not-a-uuid')).toBeNull()
    expect(tripIdFromPath(`/trips/${id}`)).toBeNull()
  })

  it('round-trips', () => {
    expect(tripIdFromPath(pathForTrip(id))).toBe(id)
    expect(pathForTrip(null)).toBe('/')
  })
})
