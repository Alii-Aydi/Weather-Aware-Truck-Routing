const TRIP_PATH = /^\/trip\/([0-9a-f-]{36})\/?$/i

/** The trip id in a /trip/<uuid> path, or null. */
export const tripIdFromPath = (path: string): string | null => TRIP_PATH.exec(path)?.[1] ?? null

export const pathForTrip = (tripId: string | null): string => (tripId ? `/trip/${tripId}` : '/')

/** Trip id in the current URL (null outside a browser, e.g. in unit tests). */
export const initialTripId = (): string | null =>
  typeof window === 'undefined' ? null : tripIdFromPath(window.location.pathname)
