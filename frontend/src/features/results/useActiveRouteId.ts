import { useAppSelector } from '../../app/store'
import type { Trip } from '../../app/types'

/** The route the panel and map focus on: the user's pick, else the recommendation. */
export function useActiveRouteId(trip: Trip | undefined): number | null {
  const selected = useAppSelector((s) => s.ui.selectedRouteId)
  if (!trip) return null
  if (selected !== null && trip.routes.some((r) => r.id === selected)) return selected
  return trip.recommendation?.route_id ?? trip.routes[0]?.id ?? null
}
