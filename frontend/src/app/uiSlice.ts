import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

import { initialTripId } from './tripPath'
import type { HeatmapLayer, Place } from './types'

export type EndpointRole = 'origin' | 'destination'

/** The start and destination being chosen in the planner, shared by the form and the map pins. */
export type Draft = Record<EndpointRole, Place | null>

/** UI state that changes at human speed. The slider hour lives in timeStore (hot path). */
export interface UiState {
  tripId: string | null
  /** true while the planner form is shown over an open trip ("Edit trip") */
  editing: boolean
  draft: Draft
  selectedRouteId: number | null
  /** checkpoint highlighted from the table or map: `${routeId}:${seq}` */
  focusedCheckpoint: string | null
  heatmapLayer: HeatmapLayer | null
  playing: boolean
}

const EMPTY_DRAFT: Draft = { origin: null, destination: null }

const initialState: UiState = {
  tripId: initialTripId(), // a shared /trip/<id> link opens straight into the trip
  editing: false,
  draft: EMPTY_DRAFT,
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
      state.draft = EMPTY_DRAFT // "Plan a new trip" starts from a blank form
      state.selectedRouteId = null
      state.focusedCheckpoint = null
      state.playing = false
    },
    /** Shows the planner over the open trip, starting from its endpoints. */
    editTrip(state, action: PayloadAction<{ origin: Place; destination: Place }>) {
      state.editing = true
      state.draft = { origin: action.payload.origin, destination: action.payload.destination }
    },
    cancelEditing(state) {
      state.editing = false
    },
    setDraftPlace(state, action: PayloadAction<{ role: EndpointRole; place: Place | null }>) {
      state.draft[action.payload.role] = action.payload.place
    },
    swapDraft(state) {
      state.draft = { origin: state.draft.destination, destination: state.draft.origin }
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

export const {
  openTrip,
  editTrip,
  cancelEditing,
  setDraftPlace,
  swapDraft,
  selectRoute,
  focusCheckpoint,
  setHeatmapLayer,
  setPlaying,
} = uiSlice.actions
