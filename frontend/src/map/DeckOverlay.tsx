import { MapboxOverlay, type MapboxOverlayProps } from '@deck.gl/mapbox'
import { useControl } from 'react-map-gl/maplibre'

/**
 * Mounts deck.gl inside the MapLibre map. `interleaved` lets deck.gl layers sit
 * between basemap layers (e.g. the weather heatmap under road labels).
 */
export function DeckOverlay(props: MapboxOverlayProps) {
  const overlay = useControl<MapboxOverlay>(() => new MapboxOverlay(props))
  overlay.setProps(props)
  return null
}
