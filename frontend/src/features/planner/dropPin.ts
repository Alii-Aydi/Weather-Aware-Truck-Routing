import { api } from '../../app/api'
import type { AppThunk } from '../../app/store'
import type { Place } from '../../app/types'
import { setDraftPlace, type Draft, type EndpointRole } from '../../app/uiSlice'
import { coordinateLabel, pinPoint } from '../../lib/geo'

/** Which endpoint a plain map click sets: the start until it exists, then the destination. */
export function clickTarget(draft: Draft): EndpointRole {
  return draft.origin ? 'destination' : 'origin'
}

/**
 * Puts a planner endpoint where the user clicked or dragged a pin. The pin is stored at once
 * under its coordinates, then renamed when the address arrives. A failed lookup keeps the
 * coordinates, which the API accepts just as well.
 */
export const dropPin =
  (lon: number, lat: number, role?: EndpointRole): AppThunk<Promise<void>> =>
  async (dispatch, getState) => {
    const point = pinPoint(lon, lat)
    const target = role ?? clickTarget(getState().ui.draft)
    const pin: Place = { ...point, label: coordinateLabel(point.lat, point.lon), kind: 'Pin' }
    dispatch(setDraftPlace({ role: target, place: pin }))

    const lookup = dispatch(api.endpoints.reverseGeocode.initiate(point))
    try {
      const named = await lookup.unwrap()
      // The store keeps this exact object until the pin moves, is cleared or replaced. Look it up
      // again rather than trusting `target`: a swap may have moved it to the other field.
      const { draft } = getState().ui
      const now = (['origin', 'destination'] as const).find((r) => draft[r] === pin)
      if (now) dispatch(setDraftPlace({ role: now, place: { ...named, ...point } }))
    } catch {
      // keep the coordinate label
    } finally {
      lookup.unsubscribe()
    }
  }
