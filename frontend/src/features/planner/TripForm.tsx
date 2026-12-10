import SwapVertIcon from '@mui/icons-material/SwapVert'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import FormControlLabel from '@mui/material/FormControlLabel'
import FormHelperText from '@mui/material/FormHelperText'
import IconButton from '@mui/material/IconButton'
import InputAdornment from '@mui/material/InputAdornment'
import LinearProgress from '@mui/material/LinearProgress'
import Stack from '@mui/material/Stack'
import Switch from '@mui/material/Switch'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { useState, type FormEvent, type ReactNode } from 'react'

import { usePlanTripMutation } from '../../app/api'
import { useAppDispatch, useAppSelector } from '../../app/store'
import type { ApiError, Interval, Trip, TripRequest, WindMetric } from '../../app/types'
import { cancelEditing, openTrip, setDraftPlace, swapDraft } from '../../app/uiSlice'
import { localInputValue, zoneName } from '../../lib/time'
import { PlaceField } from './PlaceField'

const MAX_LOAD_LB = 80_000
const DEFAULT_LOAD_LB = 42_000

/** Request fields whose API errors are shown under their own input. */
const FIELD_KEYS = ['origin', 'destination', 'departure', 'load_lb'] as const

type FieldErrors = Partial<Record<(typeof FIELD_KEYS)[number], string>>

/** The load input as a number, thousands separators allowed: "42,000" -> 42000. Blank is NaN
 * (Number('') would be 0 and silently plan an empty truck). */
function parsePounds(text: string): number {
  const digits = text.replace(/,/g, '').trim()
  return digits === '' ? Number.NaN : Number(digits)
}

function firstMessage(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return firstMessage(value[0])
  if (value && typeof value === 'object') return firstMessage(Object.values(value)[0])
  return undefined
}

/** Maps a DRF error body onto fields, plus one message for everything else. */
function readApiError(error: unknown): { fields: FieldErrors; message?: string } {
  const err = error as { status?: number | string; data?: ApiError }
  if (err?.status === 'FETCH_ERROR') {
    return {
      fields: {},
      message: "Couldn't reach the routing service. Check your connection and try again.",
    }
  }
  const data = err?.data ?? {}
  const fields: FieldErrors = {}
  for (const key of FIELD_KEYS) {
    const message = firstMessage(data[key])
    if (message) fields[key] = message
  }
  const message =
    (typeof data.detail === 'string' && data.detail) ||
    firstMessage(data.non_field_errors) ||
    (Object.keys(fields).length ? undefined : 'Planning failed. Try again in a moment.')
  return { fields, message }
}

function Field({ label, children, help }: { label: string; children: ReactNode; help?: string }) {
  return (
    <Box>
      <Typography component="div" variant="body2" sx={{ fontWeight: 700, mb: 0.75 }}>
        {label}
      </Typography>
      {children}
      {help && <FormHelperText sx={{ mx: 0 }}>{help}</FormHelperText>}
    </Box>
  )
}

export function TripForm({ trip }: { trip?: Trip }) {
  const dispatch = useAppDispatch()
  const [planTrip, { isLoading }] = usePlanTripMutation()

  // Start and destination are shared with the map, where they can be dropped and dragged as pins.
  const { origin, destination } = useAppSelector((s) => s.ui.draft)
  // Editing a trip planned for later keeps its departure instead of quietly switching to "now".
  const [plannedFor] = useState(() =>
    trip && Date.parse(trip.departure_utc) > Date.now() + 60_000
      ? localInputValue(new Date(trip.departure_utc), trip.origin.tz)
      : '',
  )
  const [departMode, setDepartMode] = useState<'now' | 'later'>(plannedFor ? 'later' : 'now')
  const [departLocal, setDepartLocal] = useState(plannedFor)
  const [load, setLoad] = useState(String(trip?.load_lb ?? DEFAULT_LOAD_LB))
  const [intervalMi, setIntervalMi] = useState<Interval>(trip?.sample_interval_mi ?? 25)
  const [hos, setHos] = useState(trip?.hos_enabled ?? true)
  const [windMetric, setWindMetric] = useState<WindMetric>(trip?.wind_metric ?? 'sustained')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState<string>()

  const originTz = origin?.tz
  const [openedAt] = useState(() => Date.now()) // bounds for the date picker
  const inputTz = originTz ?? Intl.DateTimeFormat().resolvedOptions().timeZone

  const chooseLater = () => {
    setDepartMode('later')
    if (!departLocal) {
      const nextHour = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000)
      setDepartLocal(localInputValue(nextHour, inputTz))
    }
  }

  const validate = (): FieldErrors => {
    const next: FieldErrors = {}
    if (!origin) next.origin = 'Choose a starting point from the list, or click the map.'
    if (!destination) next.destination = 'Choose a destination from the list, or click the map.'
    const pounds = parsePounds(load)
    if (!Number.isInteger(pounds) || pounds < 0 || pounds > MAX_LOAD_LB) {
      next.load_lb = `Enter a whole number from 0 to ${MAX_LOAD_LB.toLocaleString('en-US')}.`
    }
    if (departMode === 'later' && !departLocal) next.departure = 'Pick a date and time.'
    return next
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const found = validate()
    setErrors(found)
    setMessage(undefined)
    if (Object.keys(found).length || !origin || !destination) return
    const body: TripRequest = {
      origin: { label: origin.label, lat: origin.lat, lon: origin.lon },
      destination: { label: destination.label, lat: destination.lat, lon: destination.lon },
      departure: departMode === 'now' ? 'now' : departLocal,
      load_lb: parsePounds(load),
      interval_mi: intervalMi,
      hos,
      wind_metric: windMetric,
    }
    try {
      const result = await planTrip(body).unwrap()
      dispatch(openTrip(result.id))
    } catch (error) {
      const parsed = readApiError(error)
      setErrors(parsed.fields)
      setMessage(parsed.message)
    }
  }

  return (
    <Box component="form" noValidate onSubmit={submit} aria-busy={isLoading}>
      <Stack spacing={2.5}>
        <Box sx={{ position: 'relative' }}>
          <Stack spacing={1.5} sx={{ pr: 5 }}>
            <PlaceField
              id="origin"
              label="From"
              value={origin}
              onChange={(place) => dispatch(setDraftPlace({ role: 'origin', place }))}
              error={errors.origin}
            />
            <PlaceField
              id="destination"
              label="To"
              value={destination}
              onChange={(place) => dispatch(setDraftPlace({ role: 'destination', place }))}
              error={errors.destination}
            />
          </Stack>
          <Tooltip title="Swap start and destination">
            <IconButton
              onClick={() => dispatch(swapDraft())}
              aria-label="Swap start and destination"
              sx={{ position: 'absolute', right: -4, top: '50%', transform: 'translateY(-50%)' }}
            >
              <SwapVertIcon />
            </IconButton>
          </Tooltip>
        </Box>

        <Field
          label="Departure"
          help={
            departMode === 'later'
              ? `Local time at the start${originTz ? `, ${zoneName(originTz)}` : ''}. Up to 7 days ahead.`
              : undefined
          }
        >
          <ToggleButtonGroup
            exclusive
            size="small"
            fullWidth
            value={departMode}
            onChange={(_e, value: 'now' | 'later' | null) => {
              if (value === 'later') chooseLater()
              else if (value) setDepartMode(value)
            }}
            aria-label="Departure"
          >
            <ToggleButton value="now">Leave now</ToggleButton>
            <ToggleButton value="later">Pick a time</ToggleButton>
          </ToggleButtonGroup>
          {departMode === 'later' && (
            <TextField
              type="datetime-local"
              value={departLocal}
              onChange={(e) => setDepartLocal(e.target.value)}
              error={Boolean(errors.departure)}
              helperText={errors.departure}
              fullWidth
              size="small"
              sx={{ mt: 1.25 }}
              slotProps={{
                htmlInput: {
                  'aria-label': 'Departure date and time',
                  min: localInputValue(new Date(openedAt - 3_600_000), inputTz),
                  max: localInputValue(new Date(openedAt + 7 * 86_400_000), inputTz),
                },
              }}
            />
          )}
          {departMode === 'now' && errors.departure && (
            <FormHelperText error>{errors.departure}</FormHelperText>
          )}
        </Field>

        <TextField
          label="Load weight"
          value={load}
          onChange={(e) => setLoad(e.target.value)}
          error={Boolean(errors.load_lb)}
          helperText={
            errors.load_lb ?? 'Cargo weight. Heavier loads raise the risk in strong wind.'
          }
          slotProps={{
            input: { endAdornment: <InputAdornment position="end">lb</InputAdornment> },
            htmlInput: { inputMode: 'numeric' },
          }}
        />

        <Stack direction="row" spacing={2}>
          <Box sx={{ flex: 1 }}>
            <Field label="Check weather every">
              <ToggleButtonGroup
                exclusive
                size="small"
                fullWidth
                value={intervalMi}
                onChange={(_e, value: Interval | null) => value && setIntervalMi(value)}
                aria-label="Checkpoint interval"
              >
                {[10, 25, 50].map((mi) => (
                  <ToggleButton key={mi} value={mi}>
                    {mi} mi
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
            </Field>
          </Box>
          <Box sx={{ flex: 1 }}>
            <Field label="Judge wind by">
              <ToggleButtonGroup
                exclusive
                size="small"
                fullWidth
                value={windMetric}
                onChange={(_e, value: WindMetric | null) => value && setWindMetric(value)}
                aria-label="Wind measure"
              >
                <ToggleButton value="sustained">Sustained</ToggleButton>
                <ToggleButton value="gust">Gusts</ToggleButton>
              </ToggleButtonGroup>
            </Field>
          </Box>
        </Stack>

        <Box>
          <FormControlLabel
            control={<Switch checked={hos} onChange={(e) => setHos(e.target.checked)} />}
            label="Include required rest stops"
          />
          <FormHelperText sx={{ mx: 0, mt: -0.5 }}>
            Hours-of-service: a 30-minute break after 8 hours of driving and 10 hours off duty after
            11. Rest shifts when each truck meets the weather.
          </FormHelperText>
        </Box>

        {message && <Alert severity="error">{message}</Alert>}

        <Box>
          <Stack direction="row" spacing={1}>
            <Button type="submit" variant="contained" size="large" fullWidth disabled={isLoading}>
              {isLoading ? 'Checking routes and forecasts…' : 'Find the safest route'}
            </Button>
            {trip && (
              <Button
                variant="text"
                size="large"
                onClick={() => dispatch(cancelEditing())}
                disabled={isLoading}
              >
                Cancel
              </Button>
            )}
          </Stack>
          {isLoading && (
            <LinearProgress sx={{ mt: 1, borderRadius: 1 }} aria-label="Planning trip" />
          )}
        </Box>
      </Stack>
    </Box>
  )
}
