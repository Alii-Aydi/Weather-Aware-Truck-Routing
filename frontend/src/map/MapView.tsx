import Map from 'react-map-gl/maplibre'

import { DeckOverlay } from './DeckOverlay'

// OpenFreeMap: free vector tiles, no API key. Alternatives: dark, liberty, bright.
const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron'

const CONTINENTAL_US = { longitude: -96, latitude: 38.5, zoom: 3.6 }

export function MapView() {
  return (
    <Map
      initialViewState={CONTINENTAL_US}
      mapStyle={BASEMAP_STYLE}
      style={{ position: 'absolute', inset: 0 }}
    >
      <DeckOverlay interleaved layers={[]} />
    </Map>
  )
}
