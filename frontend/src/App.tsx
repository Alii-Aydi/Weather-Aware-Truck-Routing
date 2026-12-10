import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Typography from '@mui/material/Typography'
import { skipToken } from '@reduxjs/toolkit/query/react'
import { useMemo } from 'react'

import { useGetHeatmapQuery, useGetTripQuery, useHealthQuery } from './app/api'
import { useAppDispatch, useAppSelector } from './app/store'
import { tokens } from './app/theme'
import { openTrip } from './app/uiSlice'
import { useTripUrl } from './app/useTripUrl'
import { TripForm } from './features/planner/TripForm'
import { ResultsPanel } from './features/results/ResultsPanel'
import { MapView } from './map/MapView'
import { TimelineDock } from './map/TimelineDock'
import { useHeatmapFrames } from './map/heatmap/useHeatmapFrames'
import { routeGeometry } from './map/routeGeometry'

function Header() {
  return (
    <Box component="header" sx={{ px: 2, pt: 2.25, pb: 1.75 }}>
      <Typography variant="h1">Weather-Aware Truck Routing</Typography>
      <Typography variant="body2" color="text.secondary">
        Compares truck routes by the weather each one meets on the way: wind, rain and snow at the
        hour the truck gets there.
      </Typography>
    </Box>
  )
}

export default function App() {
  useTripUrl()
  const dispatch = useAppDispatch()
  const tripId = useAppSelector((s) => s.ui.tripId)
  const editing = useAppSelector((s) => s.ui.editing)
  const layer = useAppSelector((s) => s.ui.heatmapLayer)

  // Wakes a cold API instance on page load; also tells us early if the API is unreachable.
  const health = useHealthQuery()
  const tripQuery = useGetTripQuery(tripId ?? skipToken)
  const trip = tripId ? tripQuery.currentData : undefined
  const heatmapQuery = useGetHeatmapQuery(trip ? trip.id : skipToken)
  const heatmap = heatmapQuery.currentData
  const geoms = useMemo(() => trip?.routes.map(routeGeometry) ?? [], [trip])
  const paths = useMemo(() => geoms.map((g) => g.path), [geoms])
  const frames = useHeatmapFrames(heatmap, trip ? layer : null, paths)

  const notFound =
    tripId && tripQuery.isError && (tripQuery.error as { status?: number })?.status === 404

  let panel
  if (!tripId || editing) {
    panel = (
      // Top padding: the scrolling panel would clip the first field's floating label.
      <Box sx={{ px: 2, pt: { md: 1.5 }, pb: 3 }}>
        <TripForm key={trip?.id ?? 'new'} trip={editing ? trip : undefined} />
      </Box>
    )
  } else if (trip) {
    panel = <ResultsPanel trip={trip} />
  } else if (tripQuery.isError) {
    panel = (
      <Box sx={{ px: 2 }}>
        <Alert severity={notFound ? 'warning' : 'error'} sx={{ mb: 2 }}>
          {notFound
            ? "This trip link doesn't match a saved trip. It may have been mistyped."
            : "Couldn't load this trip. Check your connection and try again."}
        </Alert>
        <Button variant="contained" onClick={() => dispatch(openTrip(null))}>
          Plan a new trip
        </Button>
      </Box>
    )
  } else {
    panel = (
      <Box sx={{ px: 2, display: 'flex', alignItems: 'center', gap: 1.5 }} role="status">
        <CircularProgress size={20} />
        <Typography>Loading trip…</Typography>
      </Box>
    )
  }

  // Sized from the trip id (known from the URL at first paint), not the loaded trip, so a shared
  // link doesn't grow the map and shove the panel down when the data arrives.
  const tallMap = Boolean(tripId) && !tripQuery.isError

  // Phones: header, map, panel stacked. Desktop: header pinned over a scrolling panel, map beside.
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateAreas: { xs: '"header" "map" "panel"', md: '"header map" "panel map"' },
        gridTemplateColumns: { xs: '1fr', md: '440px 1fr' },
        gridTemplateRows: { xs: `auto ${tallMap ? '66dvh' : '40dvh'} auto`, md: 'auto 1fr' },
        height: { md: '100dvh' },
        minHeight: '100dvh',
        bgcolor: 'background.default',
      }}
    >
      <Box sx={{ gridArea: 'header', borderRight: { md: `1px solid ${tokens.rule}` } }}>
        <Header />
      </Box>
      <Box
        component="main"
        sx={{
          gridArea: 'panel',
          minHeight: 0,
          overflowY: { md: 'auto' },
          pt: { xs: 2, md: 0 },
          borderRight: { md: `1px solid ${tokens.rule}` },
        }}
      >
        {health.isError && (
          <Alert severity="warning" sx={{ mx: 2, mb: 2 }}>
            The routing service isn't responding yet. It may be starting up; try again shortly.
          </Alert>
        )}
        {panel}
      </Box>
      <Box
        component="section"
        aria-label="Route map"
        sx={{ gridArea: 'map', position: 'relative', minHeight: 0 }}
      >
        <MapView trip={trip} geoms={geoms} frames={frames} planning={!tripId || editing} />
        {trip && (
          <TimelineDock
            trip={trip}
            heatmap={heatmap}
            heatmapFailed={heatmapQuery.isError}
            framesReady={Boolean(frames)}
            layerEmpty={frames?.peak === 0}
          />
        )}
      </Box>
    </Box>
  )
}
