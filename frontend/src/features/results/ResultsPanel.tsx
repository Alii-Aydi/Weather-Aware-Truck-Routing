import EditIcon from '@mui/icons-material/EditOutlined'
import LinkIcon from '@mui/icons-material/Link'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Snackbar from '@mui/material/Snackbar'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useState } from 'react'

import { useAppDispatch } from '../../app/store'
import type { Trip } from '../../app/types'
import { setEditing } from '../../app/uiSlice'
import { formatLocal } from '../../lib/time'
import { formatPounds } from '../../lib/units'
import { CheckpointTable } from './CheckpointTable'
import { RecommendationSign } from './RecommendationSign'
import { RouteList } from './RouteList'
import { useActiveRouteId } from './useActiveRouteId'

function TripSummary({ trip }: { trip: Trip }) {
  const dispatch = useAppDispatch()
  const [copied, setCopied] = useState(false)

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setCopied(true)
    } catch {
      window.prompt('Copy this link to share the trip:', window.location.href)
    }
  }

  return (
    <Box sx={{ px: 2 }}>
      <Typography variant="h2" component="h2" sx={{ fontSize: '1.25rem' }}>
        {trip.origin.label} to {trip.destination.label}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        Leaves {formatLocal(trip.departure_utc, trip.origin.tz)} with {formatPounds(trip.load_lb)}{' '}
        of cargo. Weather checked every {trip.sample_interval_mi} mi, wind judged by{' '}
        {trip.wind_metric === 'gust' ? 'gusts' : 'sustained speed'}
        {trip.hos_enabled ? ', rest stops included.' : ', no rest stops.'}
      </Typography>
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
        <Button
          size="small"
          variant="outlined"
          startIcon={<EditIcon />}
          onClick={() => dispatch(setEditing(true))}
        >
          Edit trip
        </Button>
        <Button size="small" variant="outlined" startIcon={<LinkIcon />} onClick={copyLink}>
          Copy link
        </Button>
      </Stack>
      <Snackbar
        open={copied}
        autoHideDuration={2500}
        onClose={() => setCopied(false)}
        message="Link copied"
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      />
    </Box>
  )
}

export function ResultsPanel({ trip }: { trip: Trip }) {
  const activeId = useActiveRouteId(trip)
  const active = trip.routes.find((r) => r.id === activeId)
  return (
    <Stack spacing={2.5} sx={{ pb: 3 }}>
      <TripSummary trip={trip} />
      <Box sx={{ px: 2 }}>
        <RecommendationSign trip={trip} />
      </Box>
      {trip.notes.length > 0 && (
        <Box sx={{ px: 2 }}>
          {trip.notes.map((note) => (
            <Alert key={note} severity="info" variant="outlined" sx={{ bgcolor: '#fff' }}>
              {note}
            </Alert>
          ))}
        </Box>
      )}
      <RouteList trip={trip} activeId={activeId} />
      {active && <CheckpointTable trip={trip} route={active} />}
    </Stack>
  )
}
