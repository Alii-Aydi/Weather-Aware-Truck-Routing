import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react'

import type { HeatmapPayload, Place, Trip, TripRequest } from './types'

const baseUrl = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000/api'

/** RTK Query slice: the single place the frontend talks to the Django API. */
export const api = createApi({
  reducerPath: 'api',
  baseQuery: fetchBaseQuery({ baseUrl }),
  endpoints: (build) => ({
    health: build.query<{ status: string }, void>({ query: () => 'health' }),

    geocode: build.query<Place[], string>({
      query: (q) => ({ url: 'geocode', params: { q } }),
      keepUnusedDataFor: 300,
    }),

    /** Names a pin dropped on the map (nearest address, or its coordinates). */
    reverseGeocode: build.query<Place, { lat: number; lon: number }>({
      query: (point) => ({ url: 'reverse-geocode', params: point }),
      keepUnusedDataFor: 300,
    }),

    planTrip: build.mutation<Trip, TripRequest>({
      query: (body) => ({ url: 'trips', method: 'POST', body }),
      // Seed getTrip so opening /trip/<id> right after planning costs no request.
      async onQueryStarted(_body, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled
          dispatch(api.util.upsertQueryData('getTrip', data.id, data))
        } catch {
          // the component shows the error from the mutation result
        }
      },
    }),

    getTrip: build.query<Trip, string>({
      query: (id) => `trips/${id}`,
      keepUnusedDataFor: 600,
    }),

    getHeatmap: build.query<HeatmapPayload, string>({
      query: (id) => `trips/${id}/heatmap`,
      keepUnusedDataFor: 600,
    }),
  }),
})

export const {
  useHealthQuery,
  useGeocodeQuery,
  usePlanTripMutation,
  useGetTripQuery,
  useGetHeatmapQuery,
} = api
