/**
 * deck.gl layer factories. Static layers (routes, checkpoints, stops) are rebuilt only when the
 * trip or selection changes; time layers (heatmap frames, trucks) are rebuilt per slider tick and
 * reuse stable ids so deck.gl only diffs props (no geometry or texture re-upload).
 */
import type { Layer, PickingInfo } from '@deck.gl/core'
import { BitmapLayer, PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers'

import type { Checkpoint, RestStop, Trip } from '../app/types'
import { crossfade } from '../app/timeStore'
import { tokens } from '../app/theme'
import { hexToRgb, riskLabel, riskRgb, type RGB } from '../lib/risk'
import { formatLocal } from '../lib/time'
import { formatMiles, formatRain, formatSnow, formatWind } from '../lib/units'
import type { HeatmapFrames } from './heatmap/useHeatmapFrames'
import {
  mileAt,
  nearestTz,
  routeLetter,
  segmentAt,
  truckPosition,
  type RiskSegment,
  type RouteGeometry,
} from './routeGeometry'

const INK = hexToRgb(tokens.ink)
const WHITE: RGB = [255, 255, 255]
export const HEATMAP_OPACITY = 0.62

export interface CheckpointDatum {
  routeId: number
  cp: Checkpoint
}
interface StopDatum {
  stop: RestStop
  /** zone of the nearest checkpoint: a stop's local time is where the truck is, not the origin */
  tz: string
}
interface EndpointDatum {
  label: string
  lon: number
  lat: number
  role: 'Start' | 'Destination'
}
export interface TruckDatum {
  geom: RouteGeometry
  position: [number, number]
  mile: number
  selected: boolean
  ring: RGB
}

// --- static -----------------------------------------------------------------------------------

export function routeLayers(geoms: RouteGeometry[], selectedId: number | null): Layer[] {
  const others = geoms.filter((g) => g.route.id !== selectedId)
  const selected = geoms.filter((g) => g.route.id === selectedId)
  const common = {
    widthUnits: 'pixels' as const,
    capRounded: true,
    jointRounded: true,
    pickable: true,
  }
  return [
    new PathLayer<RouteGeometry>({
      ...common,
      id: 'route-casing-others',
      data: others,
      getPath: (g) => g.path,
      getColor: [...WHITE, 235],
      getWidth: 7,
    }),
    new PathLayer<RiskSegment>({
      ...common,
      id: 'route-risk-others',
      data: others.flatMap((g) => g.segments),
      getPath: (s) => s.path,
      getColor: (s) => [...riskRgb(s.level), 170],
      getWidth: 3.5,
    }),
    new PathLayer<RouteGeometry>({
      ...common,
      id: 'route-casing-selected',
      data: selected,
      getPath: (g) => g.path,
      getColor: [...INK, 255],
      getWidth: 10,
    }),
    new PathLayer<RiskSegment>({
      ...common,
      id: 'route-risk-selected',
      data: selected.flatMap((g) => g.segments),
      getPath: (s) => s.path,
      getColor: (s) => [...riskRgb(s.level), 255],
      getWidth: 6,
    }),
  ]
}

export function detailLayers(
  geom: RouteGeometry | undefined,
  trip: Trip,
  focused: string | null,
): Layer[] {
  const endpoints: EndpointDatum[] = [
    { ...trip.origin, role: 'Start' },
    { ...trip.destination, role: 'Destination' },
  ]
  const layers: Layer[] = []
  if (geom) {
    const checkpoints: CheckpointDatum[] = geom.route.checkpoints.map((cp) => ({
      routeId: geom.route.id,
      cp,
    }))
    const focusedCp = checkpoints.filter(({ routeId, cp }) => `${routeId}:${cp.seq}` === focused)
    layers.push(
      new ScatterplotLayer<CheckpointDatum>({
        id: 'checkpoints',
        data: checkpoints,
        getPosition: ({ cp }) => [cp.lon, cp.lat],
        getFillColor: ({ cp }) => riskRgb(cp.level),
        getLineColor: WHITE,
        radiusUnits: 'pixels',
        getRadius: 4.5,
        stroked: true,
        lineWidthUnits: 'pixels',
        getLineWidth: 1.5,
        pickable: true,
      }),
      new ScatterplotLayer<CheckpointDatum>({
        id: 'checkpoint-focus',
        data: focusedCp,
        getPosition: ({ cp }) => [cp.lon, cp.lat],
        radiusUnits: 'pixels',
        getRadius: 11,
        filled: false,
        stroked: true,
        getLineColor: INK,
        lineWidthUnits: 'pixels',
        getLineWidth: 2.5,
      }),
      new ScatterplotLayer<StopDatum>({
        id: 'rest-stops',
        data: geom.route.rest_stops.map((stop) => ({
          stop,
          tz: nearestTz(geom.route.checkpoints, stop.mile),
        })),
        getPosition: ({ stop }) => [stop.lon, stop.lat],
        getFillColor: WHITE,
        getLineColor: INK,
        radiusUnits: 'pixels',
        getRadius: 6.5,
        stroked: true,
        lineWidthUnits: 'pixels',
        getLineWidth: 2.5,
        pickable: true,
      }),
    )
  }
  layers.push(
    new ScatterplotLayer<EndpointDatum>({
      id: 'endpoints',
      data: endpoints,
      getPosition: (d) => [d.lon, d.lat],
      getFillColor: INK,
      getLineColor: WHITE,
      radiusUnits: 'pixels',
      getRadius: 7,
      stroked: true,
      lineWidthUnits: 'pixels',
      getLineWidth: 2.5,
      pickable: true,
    }),
  )
  return layers
}

// --- time-dependent ---------------------------------------------------------------------------

export function heatmapLayers(
  frames: HeatmapFrames | null,
  hour: number,
  beforeId?: string,
): Layer[] {
  if (!frames || frames.frames.length === 0) return []
  const last = frames.frames.length - 1
  // Risk is categorical: snap to the nearest hour instead of blending two levels into a third colour.
  const categorical = frames.layer === 'risk'
  const i0 = Math.min(last, categorical ? Math.round(hour) : Math.floor(hour))
  const i1 = Math.min(last, i0 + 1)
  const t = categorical || i1 === i0 ? 0 : hour - i0
  const { under, over } = crossfade(HEATMAP_OPACITY, t)
  return frames.frames.map(
    (image, i) =>
      new BitmapLayer({
        id: `heat-${frames.layer}-${i}`,
        image,
        bounds: frames.bounds,
        visible: i === i0 || (i === i1 && t > 0),
        opacity: i === i0 ? under : over,
        beforeId,
      } as ConstructorParameters<typeof BitmapLayer>[0]),
  )
}

/** Pixel radius within which two truck markers would overlap on screen. */
const TRUCK_OVERLAP_PX = 24

/**
 * Trucks to draw at ``hour``: the selected truck first in priority, and any truck it (or an
 * earlier one) would cover at this zoom is hidden, so letters never print on top of each other.
 * Returned bottom-to-top (selected last).
 */
export function visibleTrucks(
  geoms: RouteGeometry[],
  hour: number,
  selectedId: number | null,
  zoom: number,
): TruckDatum[] {
  const tolerance = (TRUCK_OVERLAP_PX * 360) / (512 * 2 ** zoom) // degrees of longitude
  const byPriority = geoms
    .map((geom) => {
      const mile = mileAt(geom.route, hour)
      return {
        geom,
        mile,
        position: truckPosition(geom, hour),
        selected: geom.route.id === selectedId,
        ring: riskRgb(segmentAt(geom, mile)?.level ?? null),
      }
    })
    .sort(
      (a, b) => Number(b.selected) - Number(a.selected) || a.geom.route.rank - b.geom.route.rank,
    )
  const kept: TruckDatum[] = []
  for (const truck of byPriority) {
    const [lon, lat] = truck.position
    const cos = Math.cos((lat * Math.PI) / 180)
    const covered = kept.some(
      (k) =>
        Math.abs(k.position[0] - lon) < tolerance &&
        Math.abs(k.position[1] - lat) < tolerance * cos,
    )
    if (!covered) kept.push(truck)
  }
  return kept.reverse()
}

export function truckLayers(
  geoms: RouteGeometry[],
  hour: number,
  selectedId: number | null,
  zoom: number,
): Layer[] {
  const data = visibleTrucks(geoms, hour, selectedId, zoom)
  return [
    new ScatterplotLayer<TruckDatum>({
      id: 'trucks',
      data,
      getPosition: (d) => d.position,
      getFillColor: WHITE,
      getLineColor: (d) => d.ring,
      radiusUnits: 'pixels',
      getRadius: (d) => (d.selected ? 12 : 9.5),
      stroked: true,
      lineWidthUnits: 'pixels',
      getLineWidth: (d) => (d.selected ? 4 : 3),
      pickable: true,
    }),
    new TextLayer<TruckDatum>({
      id: 'truck-letters',
      data,
      getPosition: (d) => d.position,
      getText: (d) => routeLetter(d.geom.route),
      getColor: INK,
      getSize: (d) => (d.selected ? 13 : 11),
      fontFamily: '"Overpass Variable", system-ui, sans-serif',
      fontWeight: 800,
      characterSet: 'ABCDEFGHIJ0123456789',
      getTextAnchor: 'middle',
      getAlignmentBaseline: 'center',
    }),
  ]
}

// --- tooltips ---------------------------------------------------------------------------------

const TOOLTIP_STYLE: Partial<CSSStyleDeclaration> = {
  backgroundColor: tokens.ink,
  color: '#fff',
  borderRadius: '8px',
  padding: '10px 12px',
  maxWidth: '290px',
  fontFamily: '"Overpass Variable", system-ui, sans-serif',
  fontSize: '13px',
  lineHeight: '1.4',
  boxShadow: '0 6px 20px rgba(0,0,0,.25)',
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  )

function checkpointHtml(cp: Checkpoint, routeLabel: string): string {
  const level = riskLabel(cp.level)
  return `
    <div class="tt-title"><span class="tt-swatch" style="background:rgb(${riskRgb(cp.level).join(',')})"></span>${escapeHtml(level)}</div>
    <div class="tt-sub">${escapeHtml(routeLabel)} at mile ${Math.round(cp.mile)}</div>
    <div class="tt-sub">${escapeHtml(formatLocal(cp.eta_utc, cp.tz))}</div>
    <div class="tt-grid">
      <span>Wind</span><span>${formatWind(cp.wind_mph)}</span>
      <span>Gusts</span><span>${formatWind(cp.gust_mph)}</span>
      <span>Rain</span><span>${formatRain(cp.rain_in_hr)}</span>
      <span>Snow</span><span>${formatSnow(cp.snow_in_hr)}</span>
    </div>
    <div class="tt-reason">${escapeHtml(cp.reason)}</div>`
}

export function tooltipFor(geoms: RouteGeometry[]) {
  const byId = new Map(geoms.map((g) => [g.route.id, g]))
  return (info: PickingInfo) => {
    const object = info.object as unknown
    if (!object || !info.layer) return null
    const id = info.layer.id
    let html: string | null = null
    if (id === 'route-risk-others' || id === 'route-risk-selected') {
      const seg = object as RiskSegment
      html = checkpointHtml(seg.checkpoint, byId.get(seg.routeId)?.route.label ?? '')
    } else if (id === 'checkpoints') {
      const { cp, routeId } = object as CheckpointDatum
      html = checkpointHtml(cp, byId.get(routeId)?.route.label ?? '')
    } else if (id === 'route-casing-others' || id === 'route-casing-selected') {
      html = `<div class="tt-title">${escapeHtml((object as RouteGeometry).route.label)}</div><div class="tt-sub">Select to see its checkpoints</div>`
    } else if (id === 'rest-stops') {
      const { stop, tz } = object as StopDatum
      const what = stop.kind === 'break_30m' ? '30-minute break' : '10-hour off-duty rest'
      html = `<div class="tt-title">${what}</div><div class="tt-sub">Mile ${Math.round(stop.mile)}, from ${escapeHtml(formatLocal(stop.start_utc, tz))}</div>`
    } else if (id === 'endpoints') {
      const d = object as EndpointDatum
      html = `<div class="tt-title">${escapeHtml(d.label)}</div><div class="tt-sub">${d.role}</div>`
    } else if (id === 'trucks') {
      const d = object as TruckDatum
      html = `<div class="tt-title">${escapeHtml(d.geom.route.label)}</div><div class="tt-sub">Mile ${Math.round(d.mile)} of ${formatMiles(d.geom.route.distance_mi)}</div>`
    }
    if (!html) return null
    // deck.gl places the card at the pointer and never flips it; near the right or bottom edge
    // shift it to the other side with `translate`, which composes with deck's own transform.
    const width = info.viewport?.width ?? Infinity
    const height = info.viewport?.height ?? Infinity
    const dx = info.x > width - 320 ? 'calc(-100% - 14px)' : '14px'
    const dy = info.y > height - 230 ? 'calc(-100% - 14px)' : '14px'
    return {
      html,
      className: 'deck-tooltip-card',
      style: { ...TOOLTIP_STYLE, translate: `${dx} ${dy}` },
    }
  }
}
