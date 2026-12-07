import type { RiskLevel, Route } from '../../app/types'

export interface RiskRun {
  level: RiskLevel | null
  from: number
  to: number
}

/** Consecutive checkpoints at the same level, merged into runs of miles. */
export function riskRuns(route: Route): RiskRun[] {
  const cps = [...route.checkpoints].sort((a, b) => a.mile - b.mile)
  const runs: RiskRun[] = []
  cps.forEach((cp, i) => {
    const from = i === 0 ? 0 : (cps[i - 1]!.mile + cp.mile) / 2
    const to = i === cps.length - 1 ? route.distance_mi : (cp.mile + cps[i + 1]!.mile) / 2
    const last = runs[runs.length - 1]
    if (last && last.level === cp.level) last.to = to
    else runs.push({ level: cp.level, from, to })
  })
  return runs
}
