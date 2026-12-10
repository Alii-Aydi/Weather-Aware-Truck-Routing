import Autocomplete from '@mui/material/Autocomplete'
import Box from '@mui/material/Box'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useEffect, useState } from 'react'

import { useGeocodeQuery } from '../../app/api'
import type { Place } from '../../app/types'

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), ms)
    return () => window.clearTimeout(timer)
  }, [value, ms])
  return debounced
}

const KIND_LABELS: Record<string, string> = {
  Geography: 'City or region',
  Street: 'Street',
  'Point Address': 'Address',
  'Address Range': 'Address',
  POI: 'Place',
  Pin: 'Dropped pin',
}

function noOptionsMessage(input: string, isError: boolean, isFetching: boolean): string {
  if (input.trim().length < 3) return 'Type at least 3 characters'
  if (isError) return "Place search isn't responding. Try again in a moment."
  if (isFetching) return 'Searching…'
  return 'No matching places in North America'
}

interface Props {
  id: string
  label: string
  value: Place | null
  onChange: (place: Place | null) => void
  error?: string
}

/** Typeahead backed by /api/geocode: waits for 3 characters and a 250 ms pause, results cached. */
export function PlaceField({ id, label, value, onChange, error }: Props) {
  const [input, setInput] = useState(value?.label ?? '')
  const query = useDebounced(input.trim(), 250)
  // No search while the box shows the chosen place: checking `input` too (not only the debounced
  // query) stops a stale search for the old text when the place changes from outside (map pin).
  const showsValue = input.trim() === value?.label
  const skip = query.length < 3 || showsValue || query === value?.label
  const { data, isFetching, isError } = useGeocodeQuery(query, { skip })
  const options = skip ? (value ? [value] : []) : (data ?? [])

  return (
    <Autocomplete
      id={id}
      options={options}
      value={value}
      inputValue={input}
      onInputChange={(_event, next) => setInput(next)}
      onChange={(_event, next) => onChange(next)}
      getOptionLabel={(option) => option.label}
      getOptionKey={(option) => `${option.lat},${option.lon},${option.label}`}
      isOptionEqualToValue={(a, b) => a.lat === b.lat && a.lon === b.lon}
      filterOptions={(all) => all}
      loading={isFetching}
      loadingText="Searching…"
      noOptionsText={noOptionsMessage(input, isError, isFetching)}
      autoHighlight
      renderOption={(props, option) => {
        const { key, ...rest } = props
        return (
          <Box
            component="li"
            key={key}
            {...rest}
            sx={{ flexDirection: 'column', alignItems: 'flex-start !important' }}
          >
            <Typography variant="body2">{option.label}</Typography>
            {option.kind && (
              <Typography variant="caption" color="text.secondary">
                {KIND_LABELS[option.kind] ?? option.kind}
              </Typography>
            )}
          </Box>
        )
      }}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          placeholder="City or address, or click the map"
          error={Boolean(error)}
          helperText={error}
        />
      )}
    />
  )
}
