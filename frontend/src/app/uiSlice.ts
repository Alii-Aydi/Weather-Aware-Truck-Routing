import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

import { initialTripId } from './tripPath'
import type { HeatmapLayer } from './types'

/** UI state that changes at human speed. The slider hour lives in timeStore (hot path). */
export interface UiState {
  tripId: string | null
  /** true while the planner form is shown over an open trip ("Edit trip") */
  editing: boolean
  selectedRouteId: number | null
  /** checkpoint highlighted from the table or map: `${routeId}:${seq}` */
  focusedCheckpoint: string | null
  heatmapLayer: HeatmapLayer | null
  playing: boolean
}

const initialState: UiState = {
  tripId: initialTripId(), // a shared /trip/<id> link opens straight into the trip
  editing: false,
  selectedRouteId: null,
  focusedCheckpoint: null,
  heatmapLayer: 'risk',
  playing: false,
}

export const uiSlice = createSlice({
  name: 'ui',
  initialState,
  reducers: {
    openTrip(state, action: PayloadAction<string | null>) {
      if (state.tripId === action.payload && !state.editing) return
      state.tripId = action.payload
      state.editing = false
      state.selectedRouteId = null
      state.focusedCheckpoint = null
      state.playing = false
    },
    setEditing(state, action: PayloadAction<boolean>) {
      state.editing = action.payload
    },
    selectRoute(state, action: PayloadAction<number>) {
      if (state.selectedRouteId === action.payload) return
      state.selectedRouteId = action.payload
      state.focusedCheckpoint = null
    },
    focusCheckpoint(state, action: PayloadAction<string | null>) {
      state.focusedCheckpoint = action.payload
    },
    setHeatmapLayer(state, action: PayloadAction<HeatmapLayer | null>) {
      state.heatmapLayer = action.payload
    },
    setPlaying(state, action: PayloadAction<boolean>) {
      state.playing = action.payload
    },
  },
})

export const { openTrip, setEditing, selectRoute, focusCheckpoint, setHeatmapLayer, setPlaying } =
  uiSlice.actions
