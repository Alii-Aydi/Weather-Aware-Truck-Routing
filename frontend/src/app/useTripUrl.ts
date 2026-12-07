import { useEffect } from 'react'

import { useAppDispatch, useAppSelector } from './store'
import { pathForTrip, tripIdFromPath } from './tripPath'
import { openTrip } from './uiSlice'

/**
 * Keeps the open trip in the URL (/trip/<id>) so results are shareable and survive reloads.
 * The store is seeded from the URL before the first render (uiSlice), so this hook only follows
 * changes: new trips push a history entry, and Back/Forward reopen the trip in the URL.
 * No router: a single dynamic path doesn't need one.
 */
export function useTripUrl(): void {
  const dispatch = useAppDispatch()
  const tripId = useAppSelector((s) => s.ui.tripId)

  useEffect(() => {
    const onPopState = () => dispatch(openTrip(tripIdFromPath(window.location.pathname)))
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [dispatch])

  useEffect(() => {
    if (tripIdFromPath(window.location.pathname) !== tripId) {
      window.history.pushState(null, '', pathForTrip(tripId))
    }
  }, [tripId])
}
