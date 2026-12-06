import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react'

const baseUrl = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000/api'

/**
 * RTK Query API slice: the single place the frontend talks to the Django API.
 * Trip planning + heatmap endpoints are added in the implementation phase.
 */
export const api = createApi({
  reducerPath: 'api',
  baseQuery: fetchBaseQuery({ baseUrl }),
  endpoints: (build) => ({
    health: build.query<{ status: string }, void>({ query: () => 'health' }),
  }),
})

export const { useHealthQuery } = api
