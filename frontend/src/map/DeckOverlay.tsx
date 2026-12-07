import { MapLibreOverlay, type MapLibreOverlayProps } from '@deck.gl/maplibre'
import { useEffect, type RefObject } from 'react'
import { useControl } from 'react-map-gl/maplibre'

interface Props extends Omit<MapLibreOverlayProps, 'layers'> {
  /** Receives the overlay so layers can be pushed imperatively (see MapView). */
  overlayRef: RefObject<MapLibreOverlay | null>
}

/**
 * Mounts deck.gl inside the MapLibre map. `interleaved` lets deck.gl layers sit between basemap
 * layers (the weather heatmap goes under road labels). Layers are not passed as props: MapView
 * sets them directly so slider ticks never go through React.
 */
export function DeckOverlay({ overlayRef, ...props }: Props) {
  const overlay = useControl<MapLibreOverlay>(() => new MapLibreOverlay(props))
  overlay.setProps(props)
  // Child effects run before the parent's, so MapView's layer effect finds it set.
  useEffect(() => {
    overlayRef.current = overlay
    return () => {
      overlayRef.current = null
    }
  }, [overlay, overlayRef])
  return null
}
