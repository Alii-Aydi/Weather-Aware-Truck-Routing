import type { PickingInfo } from '@deck.gl/core'
import type { MapLibreOverlay } from '@deck.gl/maplibre'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Map, { GeolocateControl, type MapLayerMouseEvent, type MapRef } from 'react-map-gl/maplibre'

import { useAppDispatch, useAppSelector, useAppStore } from '../app/store'
import { timeStore } from '../app/timeStore'
import type { Trip } from '../app/types'
import { focusCheckpoint, selectRoute } from '../app/uiSlice'
import { dropPin } from '../features/planner/dropPin'
import { useActiveRouteId } from '../features/results/useActiveRouteId'
import { boundsOf, type LonLat } from '../lib/geo'
import { DeckOverlay } from './DeckOverlay'
import type { HeatmapFrames } from './heatmap/useHeatmapFrames'
import {
  detailLayers,
  heatmapLayers,
  routeLayers,
  tooltipFor,
  truckLayers,
  type CheckpointDatum,
  type TruckDatum,
} from './layers'
import { PickHint, PlannerPins } from './PlannerPins'
import type { RiskSegment, RouteGeometry } from './routeGeometry'

// OpenFreeMap: free vector tiles, no API key.
const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron'
const CONTINENTAL_US = { longitude: -96, latitude: 38.5, zoom: 3.6 }
const FIT_PADDING = { top: 56, left: 56, right: 56, bottom: 210 } // clear of the timeline dock
const HOME_ZOOM = 6 // a few hundred miles across: room to pick a start and a destination
const HOME_KEY = 'truck-routing:home'
const GEO_OPTIONS: PositionOptions = { maximumAge: 30 * 60_000, timeout: 15_000 }

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Where the user was last seen, rounded to ~1 km, so the next visit opens there at once. */
function readHome(): LonLat | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HOME_KEY) ?? 'null')
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      Math.abs(value[0]) <= 180 &&
      Math.abs(value[1]) <= 90
    ) {
      return [value[0], value[1]]
    }
  } catch {
    // storage blocked or corrupt: fall back to the default view
  }
  return null
}

function saveHome({ longitude, latitude }: GeolocationCoordinates): LonLat {
  const home: LonLat = [Math.round(longitude * 100) / 100, Math.round(latitude * 100) / 100]
  try {
    localStorage.setItem(HOME_KEY, JSON.stringify(home))
  } catch {
    // private mode or storage full: we just won't remember it
  }
  return home
}

interface Props {
  trip: Trip | undefined
  /** decoded routes of ``trip`` (shared with the heatmap worker) */
  geoms: RouteGeometry[]
  frames: HeatmapFrames | null
  /** the planner form is open: map clicks and pins set its start and destination */
  planning: boolean
}

export function MapView({ trip, geoms, frames, planning }: Props) {
  const dispatch = useAppDispatch()
  const store = useAppStore()
  const activeId = useActiveRouteId(trip)
  const focused = useAppSelector((s) => s.ui.focusedCheckpoint)
  const draft = useAppSelector((s) => s.ui.draft)
  const mapRef = useRef<MapRef>(null)
  const overlayRef = useRef<MapLibreOverlay | null>(null)
  const userMovedRef = useRef(false)
  const [labelLayerId, setLabelLayerId] = useState<string>()
  const [initialView] = useState(() => {
    const home = readHome()
    return home ? { longitude: home[0], latitude: home[1], zoom: HOME_ZOOM } : CONTINENTAL_US
  })

  const selectedGeom = geoms.find((g) => g.route.id === activeId)

  const staticLayers = useMemo(
    () =>
      trip ? [...routeLayers(geoms, activeId), ...detailLayers(selectedGeom, trip, focused)] : [],
    [trip, geoms, activeId, selectedGeom, focused],
  )

  // The slider hot path: timeStore -> new time layers -> overlay.setProps. No React render.
  useEffect(() => {
    const overlay = overlayRef.current
    const map = mapRef.current
    if (!overlay) return
    const draw = (hour: number) =>
      overlay.setProps({
        layers: [
          ...heatmapLayers(frames, hour, labelLayerId),
          ...staticLayers,
          ...truckLayers(geoms, hour, activeId, map?.getZoom() ?? CONTINENTAL_US.zoom),
        ],
      })
    // Which trucks overlap depends on zoom, so redraw when a zoom settles too.
    const redraw = () => draw(timeStore.get())
    redraw()
    map?.on('zoomend', redraw)
    const unsubscribe = timeStore.subscribe(draw)
    return () => {
      unsubscribe()
      map?.off('zoomend', redraw)
    }
  }, [frames, staticLayers, geoms, activeId, labelLayerId])

  const fit = useCallback((routes: RouteGeometry[]) => {
    const map = mapRef.current
    if (!map || routes.length === 0) return
    const [sw, ne] = boundsOf(routes.map((g) => g.path))
    map.fitBounds([sw, ne], {
      padding: FIT_PADDING,
      duration: reducedMotion() ? 0 : 900,
      maxZoom: 9,
    })
  }, [])

  useEffect(() => fit(geoms), [geoms, fit])

  // A checkpoint picked in the table is brought into view if it's off screen.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !focused || !selectedGeom) return
    const cp = selectedGeom.route.checkpoints.find(
      (c) => `${selectedGeom.route.id}:${c.seq}` === focused,
    )
    if (cp && !map.getBounds().contains([cp.lon, cp.lat])) {
      map.easeTo({ center: [cp.lon, cp.lat], duration: reducedMotion() ? 0 : 600 })
    }
  }, [focused, selectedGeom])

  // A place chosen in the form (not on the map) may be off screen: bring the pins into view.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !planning) return
    const pins = [draft.origin, draft.destination].flatMap((p) => (p ? [[p.lon, p.lat]] : []))
    const view = map.getBounds()
    if (pins.length === 0 || pins.every((p) => view.contains(p as LonLat))) return
    const duration = reducedMotion() ? 0 : 900
    if (pins.length === 1) map.easeTo({ center: pins[0] as LonLat, duration })
    else map.fitBounds(boundsOf([pins as LonLat[]]), { padding: FIT_PADDING, maxZoom: 9, duration })
  }, [planning, draft.origin, draft.destination])

  // Opens on the user's location, unless they've moved on before the browser answers: a trip is
  // open, a place is chosen, or they've panned the map themselves.
  const flyHome = useCallback(() => {
    if (!('geolocation' in navigator)) return
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const home = saveHome(coords)
        const { tripId, draft: now } = store.getState().ui
        if (tripId || now.origin || now.destination || userMovedRef.current) return
        mapRef.current?.flyTo({
          center: home,
          zoom: HOME_ZOOM,
          duration: reducedMotion() ? 0 : 1200,
        })
      },
      () => {}, // denied, dismissed or unavailable: keep the current view
      GEO_OPTIONS,
    )
  }, [store])

  const onMapClick = useCallback(
    (e: MapLayerMouseEvent) => {
      // Only clicks on the map itself (not on a pin), and not the second click of a double-click.
      if (e.originalEvent.target !== mapRef.current?.getCanvas() || e.originalEvent.detail > 1) {
        return
      }
      const { lng, lat } = e.lngLat
      dispatch(dropPin(lng, lat))
    },
    [dispatch],
  )

  const onClick = useCallback(
    (info: PickingInfo) => {
      if (planning) return // clicks drop pins (onMapClick) instead of picking routes
      const object = info.object as unknown
      const id = info.layer?.id
      if (!object || !id) return
      if (id.startsWith('route-risk')) {
        const seg = object as RiskSegment
        dispatch(selectRoute(seg.routeId))
        dispatch(focusCheckpoint(`${seg.routeId}:${seg.checkpoint.seq}`))
      } else if (id.startsWith('route-casing')) {
        dispatch(selectRoute((object as RouteGeometry).route.id))
      } else if (id === 'checkpoints') {
        const { routeId, cp } = object as CheckpointDatum
        dispatch(focusCheckpoint(`${routeId}:${cp.seq}`))
      } else if (id === 'trucks') {
        dispatch(selectRoute((object as TruckDatum).geom.route.id))
      }
    },
    [dispatch, planning],
  )

  // Interleaved deck.gl doesn't own the canvas cursor; set it from hover.
  const onHover = useCallback(
    (info: PickingInfo) => {
      const canvas = mapRef.current?.getCanvas()
      if (canvas) canvas.style.cursor = planning ? 'crosshair' : info.object ? 'pointer' : ''
    },
    [planning],
  )

  useEffect(() => {
    const canvas = mapRef.current?.getCanvas()
    if (canvas) canvas.style.cursor = planning ? 'crosshair' : ''
  }, [planning])

  const getTooltip = useMemo(() => tooltipFor(geoms), [geoms])

  return (
    <>
      <Map
        ref={mapRef}
        initialViewState={initialView}
        mapStyle={BASEMAP_STYLE}
        style={{ position: 'absolute', inset: 0 }}
        attributionControl={{ compact: true }}
        doubleClickZoom={!planning} // a double-click would drop both pins
        onClick={planning ? onMapClick : undefined}
        onLoad={(event) => {
          const map = event.target
          const layers = map.getStyle().layers ?? []
          setLabelLayerId(layers.find((layer) => layer.type === 'symbol')?.id)
          map.on('movestart', (e) => {
            if (e.originalEvent) userMovedRef.current = true // a drag, wheel or pinch
          })
          fit(geoms)
          if (!store.getState().ui.tripId) flyHome() // a shared trip link shows the trip instead
        }}
      >
        <DeckOverlay
          overlayRef={overlayRef}
          interleaved
          onClick={onClick}
          onHover={onHover}
          getTooltip={getTooltip}
        />
        <GeolocateControl
          position="top-right"
          positionOptions={GEO_OPTIONS}
          fitBoundsOptions={{ maxZoom: HOME_ZOOM + 3 }}
          showAccuracyCircle={false}
          onGeolocate={(e) => saveHome(e.coords)}
        />
        {planning && <PlannerPins />}
      </Map>
      {planning && <PickHint />}
    </>
  )
}
