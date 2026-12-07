import type { PickingInfo } from '@deck.gl/core'
import type { MapLibreOverlay } from '@deck.gl/maplibre'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Map, { type MapRef } from 'react-map-gl/maplibre'

import { useAppDispatch, useAppSelector } from '../app/store'
import { timeStore } from '../app/timeStore'
import type { Trip } from '../app/types'
import { focusCheckpoint, selectRoute } from '../app/uiSlice'
import { useActiveRouteId } from '../features/results/useActiveRouteId'
import { boundsOf } from '../lib/geo'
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
import type { RiskSegment, RouteGeometry } from './routeGeometry'

// OpenFreeMap: free vector tiles, no API key.
const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron'
const CONTINENTAL_US = { longitude: -96, latitude: 38.5, zoom: 3.6 }
const FIT_PADDING = { top: 56, left: 56, right: 56, bottom: 210 } // clear of the timeline dock

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

interface Props {
  trip: Trip | undefined
  /** decoded routes of ``trip`` (shared with the heatmap worker) */
  geoms: RouteGeometry[]
  frames: HeatmapFrames | null
}

export function MapView({ trip, geoms, frames }: Props) {
  const dispatch = useAppDispatch()
  const activeId = useActiveRouteId(trip)
  const focused = useAppSelector((s) => s.ui.focusedCheckpoint)
  const mapRef = useRef<MapRef>(null)
  const overlayRef = useRef<MapLibreOverlay | null>(null)
  const [labelLayerId, setLabelLayerId] = useState<string>()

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

  const onClick = useCallback(
    (info: PickingInfo) => {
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
    [dispatch],
  )

  // Interleaved deck.gl doesn't own the canvas cursor; set it from hover.
  const onHover = useCallback((info: PickingInfo) => {
    const canvas = mapRef.current?.getCanvas()
    if (canvas) canvas.style.cursor = info.object ? 'pointer' : ''
  }, [])

  const getTooltip = useMemo(() => tooltipFor(geoms), [geoms])

  return (
    <Map
      ref={mapRef}
      initialViewState={CONTINENTAL_US}
      mapStyle={BASEMAP_STYLE}
      style={{ position: 'absolute', inset: 0 }}
      attributionControl={{ compact: true }}
      onLoad={(event) => {
        const layers = event.target.getStyle().layers ?? []
        setLabelLayerId(layers.find((layer) => layer.type === 'symbol')?.id)
        fit(geoms)
      }}
    >
      <DeckOverlay
        overlayRef={overlayRef}
        interleaved
        onClick={onClick}
        onHover={onHover}
        getTooltip={getTooltip}
      />
    </Map>
  )
}
