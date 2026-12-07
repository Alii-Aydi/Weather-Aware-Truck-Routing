import Box from '@mui/material/Box'

import type { RiskLevel, Route } from '../../app/types'
import { riskHex, riskLabel } from '../../lib/risk'
import { formatRiskMiles } from '../../lib/units'
import { riskRuns, type RiskRun } from './riskRuns'

function summary(route: Route, runs: RiskRun[]): string {
  const miles = new Map<RiskLevel | null, number>()
  for (const run of runs) miles.set(run.level, (miles.get(run.level) ?? 0) + run.to - run.from)
  const parts = [...miles.entries()]
    .sort(([a], [b]) => (b ?? -1) - (a ?? -1))
    .map(([level, mi]) => `${formatRiskMiles(mi)} ${riskLabel(level)}`)
  return `Risk along ${route.label}: ${parts.join(', ')}`
}

/** Risk along the route, drawn to scale by miles, with a surface gap between runs. */
export function RiskStrip({ route, height = 10 }: { route: Route; height?: number }) {
  const runs = riskRuns(route)
  const total = route.distance_mi || 1
  return (
    <Box
      role="img"
      aria-label={summary(route, runs)}
      sx={{ display: 'flex', gap: '2px', height, width: '100%' }}
    >
      {runs.map((run) => (
        <Box
          key={run.from}
          sx={{
            flexGrow: (run.to - run.from) / total,
            flexBasis: 0,
            minWidth: 3,
            bgcolor: riskHex(run.level),
            borderRadius: '3px',
          }}
        />
      ))}
    </Box>
  )
}
