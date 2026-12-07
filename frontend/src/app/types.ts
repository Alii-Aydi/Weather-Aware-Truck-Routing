/** Mirrors backend/trips/serializers.py. Imperial units, UTC ISO timestamps, IANA zones. */

export type RiskLevel = 0 | 1 | 2 | 3 | 4
export type WindMetric = 'sustained' | 'gust'
export type Interval = 10 | 25 | 50

export interface Place {
  label: string
  lat: number
  lon: number
  kind?: string
  /** IANA zone (geocode results carry it; used to label departure times) */
  tz?: string
}

export interface TripRequest {
  origin: Place
  destination: Place
  /** "now" or origin-local wall-clock time "YYYY-MM-DDTHH:MM" */
  departure: string
  load_lb: number
  interval_mi: Interval
  hos: boolean
  wind_metric: WindMetric
}

export interface Checkpoint {
  seq: number
  kind: 'origin' | 'sample' | 'destination'
  mile: number
  owned_mi: number
  lat: number
  lon: number
  eta_utc: string
  tz: string
  wind_mph: number | null
  gust_mph: number | null
  rain_in_hr: number | null
  snow_in_hr: number | null
  level: RiskLevel | null
  level_label: string
  deciding: string[]
  reason: string
}

export interface RestStop {
  kind: 'break_30m' | 'off_duty_10h'
  mile: number
  lat: number
  lon: number
  start_utc: string
  end_utc: string
}

export interface RouteRisk {
  no_travel_mi: number
  severe_mi: number
  high_mi: number
  unknown_mi: number
  avg_risk: number | null
  max_level: RiskLevel | null
  max_level_label: string
}

export interface Comparison {
  criterion: string
  text: string
}

export interface Route {
  id: number
  index: number
  label: string
  strategy: string
  rank: number
  is_recommended: boolean
  comparison: Comparison
  polyline: string
  distance_m: number
  distance_mi: number
  drive_time_s: number
  total_time_s: number
  traffic_delay_s: number
  arrival_utc: string
  risk: RouteRisk
  /** [elapsed seconds since departure, mile] knots; the truck holds still during rest stops */
  progress: [number, number][]
  checkpoints: Checkpoint[]
  rest_stops: RestStop[]
}

export interface Endpoint extends Place {
  tz: string
}

export interface Trip {
  id: string
  created_at: string
  origin: Endpoint
  destination: Endpoint
  departure_utc: string
  load_lb: number
  sample_interval_mi: Interval
  hos_enabled: boolean
  wind_metric: WindMetric
  no_safe_route: boolean
  first_no_travel: {
    route_id: number
    mile: number
    eta_utc: string
    tz: string
    reason: string
  } | null
  recommendation: {
    route_id: number
    label: string
    criterion: string
    text: string
    extra_time_vs_fastest_s: number
    fastest_route_id: number
  } | null
  notes: string[]
  routes: Route[]
}

export type HeatmapLayer = 'risk' | 'wind' | 'rain' | 'snow'

export interface HeatmapPayload {
  grid: {
    west: number
    north: number
    east: number
    south: number
    step: number
    nx: number
    ny: number
    rows: 'north_to_south'
  }
  start_utc: string
  hours: number
  /** corridor half-width around the routes (absent in snapshots frozen before it was added) */
  buffer_mi?: number
  no_data: number
  scales: { wind: number; rain: number; snow: number }
  thresholds: { wind: number[]; rain: number[]; snow: number[] }
  cells: number
  unavailable_cells: number
  /** base64: one byte per cell, 1 = inside the corridor */
  mask: string
  /** base64 bytes laid out [hour][row][column] */
  layers: Record<HeatmapLayer, string>
}

export interface ApiError {
  detail?: string
  code?: string
  [field: string]: unknown
}
