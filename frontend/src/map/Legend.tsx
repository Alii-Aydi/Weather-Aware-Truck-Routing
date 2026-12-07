import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'

import type { HeatmapLayer, HeatmapPayload } from '../app/types'
import { RISK_LEVELS, RISK_HEX, RISK_LABELS, UNKNOWN_HEX } from '../lib/risk'
import { LEGEND_RANGE, legendGradient } from './heatmap/frames'
import { HEATMAP_OPACITY } from './layers'

const TITLES: Record<Exclude<HeatmapLayer, 'risk'>, string> = {
  wind: 'Wind speed',
  rain: 'Rain rate',
  snow: 'Snowfall rate',
}

/** Tick labels at the ends hang inward so they never overflow the bar; others are centred. */
function tickPlacement(value: number, max: number): { transform: string; alignItems: string } {
  if (value === 0) return { transform: 'none', alignItems: 'flex-start' }
  if (value === max) return { transform: 'translateX(-100%)', alignItems: 'flex-end' }
  return { transform: 'translateX(-50%)', alignItems: 'center' }
}

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <Box component="li" sx={{ display: 'flex', alignItems: 'center', gap: 0.6 }}>
      <Box
        aria-hidden
        sx={{ width: 12, height: 12, borderRadius: '3px', bgcolor: color, flex: 'none' }}
      />
      <Typography variant="caption" sx={{ whiteSpace: 'nowrap' }}>
        {label}
      </Typography>
    </Box>
  )
}

/** Risk: the five levels. Weather: a value-linear ramp whose ticks are the risk-band edges. */
export function Legend({ layer, payload }: { layer: HeatmapLayer; payload: HeatmapPayload }) {
  if (layer === 'risk') {
    return (
      <Box
        component="ul"
        aria-label="Risk levels"
        sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.25, m: 0, p: 0, listStyle: 'none' }}
      >
        {RISK_LEVELS.map((level) => (
          <Swatch key={level} color={RISK_HEX[level]} label={RISK_LABELS[level]} />
        ))}
        <Swatch color={UNKNOWN_HEX} label="No forecast" />
      </Box>
    )
  }

  const { max, unit } = LEGEND_RANGE[layer]
  const ticks = (payload.thresholds?.[layer] ?? []).filter((value) => value <= max)
  return (
    <Box>
      <Typography variant="caption" component="div" sx={{ fontWeight: 700, mb: 0.25 }}>
        {TITLES[layer]}, {unit}. Ticks mark where the risk level steps up.
      </Typography>
      <Box sx={{ position: 'relative', height: 30 }}>
        <Box
          aria-hidden
          sx={{
            height: 10,
            borderRadius: '3px',
            background: legendGradient(layer, payload.scales[layer], HEATMAP_OPACITY),
            boxShadow: 'inset 0 0 0 1px rgba(0,0,0,.08)',
          }}
        />
        {[0, ...ticks].map((value) => (
          <Box
            key={value}
            sx={{
              position: 'absolute',
              top: 8,
              left: `${(value / max) * 100}%`,
              ...tickPlacement(value, max),
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <Box aria-hidden sx={{ width: '1.5px', height: 6, bgcolor: 'text.primary' }} />
            <Typography variant="caption" sx={{ fontSize: '0.75rem', lineHeight: 1.2 }}>
              {value}
            </Typography>
          </Box>
        ))}
      </Box>
    </Box>
  )
}
