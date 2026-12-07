import PauseIcon from '@mui/icons-material/Pause'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import Box from '@mui/material/Box'
import IconButton from '@mui/material/IconButton'
import Paper from '@mui/material/Paper'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useEffect, useRef } from 'react'

import { useAppDispatch, useAppSelector } from '../app/store'
import { MAX_HOUR, timeStore } from '../app/timeStore'
import type { HeatmapLayer, HeatmapPayload, Trip } from '../app/types'
import { setHeatmapLayer, setPlaying } from '../app/uiSlice'
import { formatLocal } from '../lib/time'
import { Legend } from './Legend'

const PLAY_HOURS_PER_SECOND = 3 // two days of forecast in 16 seconds

function elapsedText(hour: number): string {
  const minutes = Math.round(hour * 60)
  if (minutes === 0) return 'At departure'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${h ? `${h} h ` : ''}${m ? `${m} min ` : ''}after departure`
}

const EMPTY_LAYER_TEXT: Partial<Record<HeatmapLayer, string>> = {
  rain: 'No rain forecast anywhere in the corridor during these 48 hours.',
  snow: 'No snow forecast anywhere in the corridor during these 48 hours.',
}

interface Props {
  trip: Trip
  heatmap: HeatmapPayload | undefined
  heatmapFailed: boolean
  framesReady: boolean
  /** the selected weather layer is zero across the whole corridor and window */
  layerEmpty: boolean
}

/**
 * Time slider + weather layer switcher, floating over the map.
 *
 * The slider is a native range input driven imperatively: scrubbing and playback write to
 * timeStore and update the readout through refs, so the hot path renders no React components.
 */
export function TimelineDock({ trip, heatmap, heatmapFailed, framesReady, layerEmpty }: Props) {
  const dispatch = useAppDispatch()
  const playing = useAppSelector((s) => s.ui.playing)
  const layer = useAppSelector((s) => s.ui.heatmapLayer)
  const inputRef = useRef<HTMLInputElement>(null)
  const clockRef = useRef<HTMLSpanElement>(null)
  const elapsedRef = useRef<HTMLSpanElement>(null)
  const departure = new Date(trip.departure_utc).getTime()
  const tz = trip.origin.tz
  const emptyLayerText = layer && layerEmpty ? EMPTY_LAYER_TEXT[layer] : undefined

  // Imperative readout: runs on every slider change without a React render.
  useEffect(() => {
    const paint = (hour: number) => {
      const input = inputRef.current
      const clock = formatLocal(departure + hour * 3_600_000, tz)
      const elapsed = elapsedText(hour)
      if (input) {
        if (Number(input.value) !== hour) input.value = String(hour)
        input.style.setProperty('--fill', `${(hour / MAX_HOUR) * 100}%`)
        input.setAttribute('aria-valuetext', `${elapsed}, ${clock}`)
      }
      if (clockRef.current) clockRef.current.textContent = clock
      if (elapsedRef.current) elapsedRef.current.textContent = elapsed
    }
    paint(timeStore.get())
    return timeStore.subscribe(paint)
  }, [departure, tz])

  // A new trip starts at its departure.
  useEffect(() => {
    timeStore.set(0)
  }, [trip.id])

  useEffect(() => {
    if (!playing) return
    if (timeStore.get() >= MAX_HOUR) timeStore.set(0)
    let frame = 0
    let last = performance.now()
    const tick = (now: number) => {
      const next = timeStore.get() + ((now - last) / 1000) * PLAY_HOURS_PER_SECOND
      last = now
      timeStore.set(next)
      if (next >= MAX_HOUR) {
        dispatch(setPlaying(false))
        return
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, dispatch])

  return (
    <Paper
      component="section"
      aria-label="Forecast timeline"
      sx={{
        position: 'absolute',
        left: { xs: 8, md: 16 },
        right: { xs: 8, md: 16 },
        bottom: 34, // clear of the map attribution
        maxWidth: 760,
        mx: 'auto',
        px: { xs: 1.5, md: 2 },
        py: 1.25,
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '12px',
        boxShadow: '0 6px 24px rgba(31,36,41,.14)',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
        <IconButton
          onClick={() => dispatch(setPlaying(!playing))}
          aria-label={playing ? 'Pause' : 'Play the forecast'}
          sx={{
            bgcolor: 'text.primary',
            color: '#fff',
            '&:hover': { bgcolor: '#000' },
            flex: 'none',
          }}
        >
          {playing ? <PauseIcon /> : <PlayArrowIcon />}
        </IconButton>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
            <Typography component="span" ref={clockRef} sx={{ fontWeight: 800 }} />
            <Typography component="span" ref={elapsedRef} variant="body2" color="text.secondary" />
          </Box>
          <input
            ref={inputRef}
            className="time-range"
            type="range"
            min={0}
            max={MAX_HOUR}
            step={0.25}
            defaultValue={0}
            aria-label="Hours after departure"
            onInput={(e) => timeStore.set(Number(e.currentTarget.value))}
          />
        </Box>
      </Box>

      <Box
        sx={{
          display: 'flex',
          alignItems: { xs: 'stretch', sm: 'center' },
          flexDirection: { xs: 'column', sm: 'row' },
          gap: { xs: 1, sm: 2 },
          mt: 1,
        }}
      >
        <ToggleButtonGroup
          exclusive
          size="small"
          value={layer ?? 'off'}
          onChange={(_e, value: HeatmapLayer | 'off' | null) => {
            if (value) dispatch(setHeatmapLayer(value === 'off' ? null : value))
          }}
          aria-label="Weather layer"
          sx={{ flex: 'none' }}
        >
          <ToggleButton value="risk">Risk</ToggleButton>
          <ToggleButton value="wind">Wind</ToggleButton>
          <ToggleButton value="rain">Rain</ToggleButton>
          <ToggleButton value="snow">Snow</ToggleButton>
          <ToggleButton value="off">Off</ToggleButton>
        </ToggleButtonGroup>
        <Box sx={{ flex: 1, minWidth: 0 }} aria-live="polite">
          {layer && heatmapFailed && (
            <Typography variant="caption" color="text.secondary">
              The weather layer couldn't load. Routes and checkpoints are unaffected.
            </Typography>
          )}
          {layer && !heatmapFailed && (!heatmap || !framesReady) && (
            <Typography variant="caption" color="text.secondary">
              Loading the weather layer for the corridor…
            </Typography>
          )}
          {layer &&
            heatmap &&
            framesReady &&
            (emptyLayerText ? (
              // An all-zero layer draws an empty map; say so, or it looks like a failure.
              <Typography variant="caption" color="text.secondary">
                {emptyLayerText}
              </Typography>
            ) : (
              <Legend layer={layer} payload={heatmap} />
            ))}
          {!layer && (
            <Typography variant="caption" color="text.secondary">
              Weather layer hidden. Trucks still move with the slider.
            </Typography>
          )}
        </Box>
      </Box>
    </Paper>
  )
}
