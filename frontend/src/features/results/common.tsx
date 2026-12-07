import Box from '@mui/material/Box'

import type { RiskLevel, Route } from '../../app/types'
import { riskHex, riskLabel } from '../../lib/risk'
import { routeLetter } from '../../map/routeGeometry'

/** Route identity as a US-route-style shield with its letter. */
export function RouteShield({ route, size = 30 }: { route: Route; size?: number }) {
  return (
    <Box
      component="svg"
      viewBox="0 0 30 32"
      width={size}
      height={(size * 32) / 30}
      aria-hidden
      sx={{ flex: 'none', display: 'block' }}
    >
      <path
        d="M2 3.5C6 4.5 11 3.6 15 1.5c4 2.1 9 3 13 2 .8 5 .9 9.6-.6 14.2C25.6 23.9 20.7 28 15 30.5 9.3 28 4.4 23.9 2.6 17.7 1.1 13.1 1.2 8.5 2 3.5Z"
        fill="#fff"
        stroke="currentColor"
        strokeWidth="2.2"
      />
      <text
        x="15"
        y="20.5"
        textAnchor="middle"
        fontSize="15"
        fontWeight="800"
        fill="currentColor"
        style={{ fontFamily: 'inherit' }}
      >
        {routeLetter(route)}
      </text>
    </Box>
  )
}

/** Colour swatch + text label: a risk level is never shown by colour alone. */
export function RiskTag({ level, label }: { level: RiskLevel | null; label?: string }) {
  return (
    <Box
      component="span"
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, whiteSpace: 'nowrap' }}
    >
      <Box
        component="span"
        aria-hidden
        sx={{
          width: 10,
          height: 10,
          borderRadius: '3px',
          bgcolor: riskHex(level),
          boxShadow: 'inset 0 0 0 1px rgba(0,0,0,.12)',
          flex: 'none',
        }}
      />
      {label ?? riskLabel(level)}
    </Box>
  )
}
