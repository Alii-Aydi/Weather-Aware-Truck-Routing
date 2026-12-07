import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import type { ReactNode } from 'react'

import { tokens } from '../../app/theme'
import type { Trip } from '../../app/types'
import { RISK_HEX } from '../../lib/risk'
import { formatDuration, formatLocal } from '../../lib/time'
import { formatMiles } from '../../lib/units'

function SignRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, alignItems: 'baseline' }}>
      <Typography component="span" sx={{ fontSize: '0.9375rem', fontWeight: 600, opacity: 0.88 }}>
        {label}
      </Typography>
      <Typography
        component="span"
        sx={{ fontSize: '1.0625rem', fontWeight: 800, textAlign: 'right' }}
      >
        {value}
      </Typography>
    </Box>
  )
}

/**
 * The one loud element: the recommendation as an FHWA guide sign (white border inset on green),
 * with a mileage-sign panel underneath. When every route crosses No-Travel conditions it turns
 * into a dark warning panel instead.
 */
export function RecommendationSign({ trip }: { trip: Trip }) {
  const rec = trip.recommendation
  const route = trip.routes.find((r) => r.id === rec?.route_id)
  if (!rec || !route) return null
  const danger = trip.no_safe_route
  const fastest = trip.routes.find((r) => r.id === rec.fastest_route_id)
  const hit = trip.first_no_travel

  return (
    <Box
      component="section"
      aria-labelledby="recommendation-title"
      sx={{
        bgcolor: danger ? tokens.ink : tokens.signGreen,
        color: '#fff',
        borderRadius: '12px',
        p: '5px',
      }}
    >
      <Box sx={{ border: '2px solid #fff', borderRadius: '9px', px: 2.25, pt: 1.75, pb: 2 }}>
        {danger ? (
          <>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.75 }}>
              <Box
                aria-hidden
                sx={{
                  width: 14,
                  height: 14,
                  bgcolor: RISK_HEX[4],
                  borderRadius: '3px',
                  outline: '2px solid #fff',
                }}
              />
              <Typography component="p" sx={{ fontWeight: 700 }}>
                No Travel conditions on every route
              </Typography>
            </Box>
            <Typography id="recommendation-title" variant="h2" component="h2">
              Least risky: {route.label}
            </Typography>
            {hit && (
              <Typography sx={{ mt: 1, opacity: 0.92 }}>
                It reaches No Travel at mile {Math.round(hit.mile)}, around{' '}
                {formatLocal(hit.eta_utc, hit.tz)}. A later departure may avoid it.
              </Typography>
            )}
          </>
        ) : (
          <>
            <Typography component="p" sx={{ fontWeight: 600, opacity: 0.88 }}>
              Recommended route
            </Typography>
            <Typography id="recommendation-title" variant="h2" component="h2">
              Take {route.label}
            </Typography>
            {rec.text && <Typography sx={{ mt: 0.75, opacity: 0.95 }}>{rec.text}.</Typography>}
          </>
        )}

        <Box
          sx={{
            borderTop: '2px solid rgba(255,255,255,.85)',
            mt: 1.75,
            pt: 1.25,
            display: 'grid',
            gap: 0.5,
          }}
        >
          <SignRow label={trip.destination.label} value={formatMiles(route.distance_mi)} />
          <SignRow
            label={trip.hos_enabled ? 'Trip time with rest' : 'Trip time'}
            value={formatDuration(route.total_time_s)}
          />
          <SignRow label="Arrives" value={formatLocal(route.arrival_utc, trip.destination.tz)} />
          {fastest && fastest.id !== route.id && rec.extra_time_vs_fastest_s > 0 && (
            <SignRow
              label={`Slower than ${fastest.label}`}
              value={`+${formatDuration(rec.extra_time_vs_fastest_s)}`}
            />
          )}
        </Box>
      </Box>
    </Box>
  )
}
