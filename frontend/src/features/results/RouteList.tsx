import Box from '@mui/material/Box'
import ButtonBase from '@mui/material/ButtonBase'
import Typography from '@mui/material/Typography'

import { useAppDispatch } from '../../app/store'
import { tokens } from '../../app/theme'
import type { Route, Trip } from '../../app/types'
import { selectRoute } from '../../app/uiSlice'
import { formatDuration, formatShort } from '../../lib/time'
import { formatMiles, formatRiskMiles } from '../../lib/units'
import { RiskStrip } from './RiskStrip'
import { RiskTag, RouteShield } from './common'

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" component="div">
        {label}
      </Typography>
      <Typography variant="body2" component="div" sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
        {value}
      </Typography>
    </Box>
  )
}

function RouteRow({ route, trip, active }: { route: Route; trip: Trip; active: boolean }) {
  const dispatch = useAppDispatch()
  const elevated = route.risk.high_mi + route.risk.severe_mi + route.risk.no_travel_mi
  return (
    <ButtonBase
      onClick={() => dispatch(selectRoute(route.id))}
      aria-pressed={active}
      sx={{
        display: 'block',
        width: '100%',
        textAlign: 'left',
        px: 2,
        py: 1.75,
        borderLeft: '4px solid',
        borderLeftColor: active ? tokens.ink : 'transparent',
        bgcolor: active ? '#fff' : 'transparent',
        transition: 'background-color 120ms',
        '&:hover': { bgcolor: active ? '#fff' : 'rgba(255,255,255,.6)' },
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
        <Box sx={{ color: tokens.ink }}>
          <RouteShield route={route} />
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h3" component="h3">
            {route.label}
          </Typography>
          {route.is_recommended && (
            <Typography variant="caption" sx={{ color: tokens.signGreen, fontWeight: 700 }}>
              {trip.no_safe_route ? 'Least risky' : 'Recommended'}
            </Typography>
          )}
        </Box>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          <RiskTag level={route.risk.max_level} label={`Worst: ${route.risk.max_level_label}`} />
        </Typography>
      </Box>

      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, auto)',
          justifyContent: 'space-between',
          gap: 1.5,
          mt: 1.25,
        }}
      >
        <Stat label="Distance" value={formatMiles(route.distance_mi)} />
        <Stat
          label={trip.hos_enabled ? 'With rest' : 'Trip time'}
          value={formatDuration(route.total_time_s)}
        />
        <Stat label="Arrives" value={formatShort(route.arrival_utc, trip.destination.tz)} />
      </Box>

      <Box sx={{ mt: 1.25 }}>
        <RiskStrip route={route} />
      </Box>

      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.75 }}>
        {elevated > 0 ? `${formatRiskMiles(elevated)} at High or worse` : 'No High-risk miles'}
        {route.risk.unknown_mi > 0 &&
          `, ${formatRiskMiles(route.risk.unknown_mi)} without a forecast`}
        {!route.is_recommended && route.comparison.text && `. ${route.comparison.text}.`}
      </Typography>
    </ButtonBase>
  )
}

export function RouteList({ trip, activeId }: { trip: Trip; activeId: number | null }) {
  return (
    <Box component="section" aria-labelledby="routes-title">
      <Typography id="routes-title" variant="h3" component="h2" sx={{ px: 2, mb: 0.5 }}>
        {trip.routes.length === 1
          ? 'Only one truck route found'
          : `${trip.routes.length} truck routes compared`}
      </Typography>
      <Box sx={{ borderTop: `1px solid ${tokens.rule}` }}>
        {trip.routes.map((route) => (
          <Box key={route.id} sx={{ borderBottom: `1px solid ${tokens.rule}` }}>
            <RouteRow route={route} trip={trip} active={route.id === activeId} />
          </Box>
        ))}
      </Box>
    </Box>
  )
}
