import Box from '@mui/material/Box'
import Paper from '@mui/material/Paper'
import Typography from '@mui/material/Typography'
import { Marker } from 'react-map-gl/maplibre'

import { useAppDispatch, useAppSelector } from '../app/store'
import { tokens } from '../app/theme'
import type { EndpointRole } from '../app/uiSlice'
import { dropPin } from '../features/planner/dropPin'

const ROLES = [
  { role: 'origin', text: 'From', color: tokens.signGreen },
  { role: 'destination', text: 'To', color: tokens.ink },
] as const satisfies readonly { role: EndpointRole; text: string; color: string }[]

/** A small guide-sign tab with a pointer whose tip sits on the place (anchor: bottom). */
function Pin({ text, color, label }: { text: string; color: string; label: string }) {
  return (
    <Box
      role="img"
      aria-label={`${text}: ${label}. Drag to move.`}
      title={`${label}\nDrag to move`}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        cursor: 'grab',
        filter: 'drop-shadow(0 1px 2px rgba(0, 0, 0, 0.35))',
        '&:active': { cursor: 'grabbing' },
      }}
    >
      <Box
        sx={{
          bgcolor: color,
          color: '#fff',
          border: '2px solid #fff',
          borderRadius: '6px',
          px: 0.75,
          fontSize: 12,
          fontWeight: 800,
          lineHeight: '18px',
        }}
      >
        {text}
      </Box>
      <Box
        sx={{
          width: 0,
          height: 0,
          mt: '-1px',
          borderLeft: '6px solid transparent',
          borderRight: '6px solid transparent',
          borderTop: `8px solid ${color}`,
        }}
      />
    </Box>
  )
}

/** The planner's start and destination as draggable pins. */
export function PlannerPins() {
  const dispatch = useAppDispatch()
  const draft = useAppSelector((s) => s.ui.draft)
  return ROLES.map(({ role, text, color }) => {
    const place = draft[role]
    if (!place) return null
    return (
      <Marker
        key={role}
        longitude={place.lon}
        latitude={place.lat}
        anchor="bottom"
        draggable
        onDragEnd={(e) => dispatch(dropPin(e.lngLat.lng, e.lngLat.lat, role))}
      >
        <Pin text={text} color={color} label={place.label} />
      </Marker>
    )
  })
}

/** Says what the next map click will do. Never blocks the map (no pointer events). */
export function PickHint() {
  const { origin, destination } = useAppSelector((s) => s.ui.draft)
  const [lead, field, tail] = !origin
    ? ['Click the map to set ', 'From', '']
    : !destination
      ? ['Now click the map to set ', 'To', '']
      : ['Drag a pin to adjust. A click moves ', 'To', '.']
  return (
    <Paper
      role="status"
      sx={{
        position: 'absolute',
        top: 10,
        left: '50%',
        transform: 'translateX(-50%)',
        maxWidth: 'calc(100% - 120px)',
        px: 1.5,
        py: 0.5,
        borderRadius: 999,
        border: `1px solid ${tokens.rule}`,
        boxShadow: '0 1px 3px rgba(0, 0, 0, 0.12)',
        pointerEvents: 'none',
        textAlign: 'center',
      }}
    >
      <Typography variant="body2">
        {lead}
        <b>{field}</b>
        {tail}
      </Typography>
    </Paper>
  )
}
