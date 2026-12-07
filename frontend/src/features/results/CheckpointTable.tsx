import Box from '@mui/material/Box'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Typography from '@mui/material/Typography'
import { Fragment, useEffect, useRef } from 'react'

import { useAppDispatch, useAppSelector } from '../../app/store'
import { tokens } from '../../app/theme'
import type { Checkpoint, RestStop, Route, Trip } from '../../app/types'
import { focusCheckpoint } from '../../app/uiSlice'
import { formatShort } from '../../lib/time'
import { nearestTz } from '../../map/routeGeometry'
import { RiskTag } from './common'

type Row = { kind: 'checkpoint'; cp: Checkpoint } | { kind: 'stop'; stop: RestStop }

const Unit = ({ children }: { children: string }) => (
  <Box component="span" sx={{ display: 'block', fontWeight: 400, fontSize: '0.75rem' }}>
    {children}
  </Box>
)

/** A button that reads as the plain mile number; the row around it carries the hover state. */
const disclosureSx = {
  font: 'inherit',
  color: 'inherit',
  background: 'none',
  border: 0,
  p: 0,
  m: 0,
  cursor: 'pointer',
  fontVariantNumeric: 'tabular-nums',
  borderRadius: '2px',
  '&:focus-visible': { outline: `2px solid ${tokens.focus}`, outlineOffset: 2 },
} as const

const num = (value: number | null, digits: number) => (value === null ? '—' : value.toFixed(digits))

function rowsFor(route: Route): Row[] {
  const rows: Row[] = route.checkpoints.map((cp) => ({ kind: 'checkpoint', cp }))
  for (const stop of route.rest_stops) rows.push({ kind: 'stop', stop })
  const mileOf = (row: Row) => (row.kind === 'checkpoint' ? row.cp.mile : row.stop.mile + 0.001)
  return rows.sort((a, b) => mileOf(a) - mileOf(b))
}

/** Every checkpoint of the active route, in order, with the rest stops in between. */
export function CheckpointTable({ trip, route }: { trip: Trip; route: Route }) {
  const dispatch = useAppDispatch()
  const focused = useAppSelector((s) => s.ui.focusedCheckpoint)
  const bodyRef = useRef<HTMLTableSectionElement>(null)
  const gusts = trip.wind_metric === 'gust'

  // A checkpoint clicked on the map scrolls its row into view.
  useEffect(() => {
    if (!focused) return
    const row = bodyRef.current?.querySelector<HTMLElement>(`[data-key="${focused}"]`)
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [focused])

  return (
    <Box component="section" aria-labelledby="checkpoints-title">
      <Typography id="checkpoints-title" variant="h3" component="h2" sx={{ px: 2, mb: 0.25 }}>
        Checkpoints on {route.label}
      </Typography>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ px: 2, mb: 1 }}>
        Forecast for the hour the truck reaches each point. Times are local to the checkpoint.
        Select a row to see why it got its level.
      </Typography>
      <Table
        size="small"
        stickyHeader
        aria-labelledby="checkpoints-title"
        sx={{
          bgcolor: '#fff',
          '& th, & td': { px: '5px', fontSize: '0.8125rem' },
          '& th': { verticalAlign: 'top' },
          '& th:first-of-type, & td:first-of-type': { pl: 2 },
          '& th:last-of-type, & td:last-of-type': { pr: 2 },
        }}
      >
        <TableHead>
          <TableRow>
            <TableCell align="right">Mile</TableCell>
            <TableCell>Arrives</TableCell>
            <TableCell align="right">
              {gusts ? 'Gusts' : 'Wind'}
              <Unit>mph</Unit>
            </TableCell>
            <TableCell align="right">
              Rain
              <Unit>in/hr</Unit>
            </TableCell>
            <TableCell align="right">
              Snow
              <Unit>in/hr</Unit>
            </TableCell>
            <TableCell>Risk</TableCell>
          </TableRow>
        </TableHead>
        <TableBody ref={bodyRef}>
          {rowsFor(route).map((row) => {
            if (row.kind === 'stop') {
              const { stop } = row
              const tz = nearestTz(route.checkpoints, stop.mile)
              return (
                <TableRow key={`stop-${stop.start_utc}`} sx={{ bgcolor: tokens.concrete }}>
                  <TableCell align="right">{Math.round(stop.mile)}</TableCell>
                  <TableCell colSpan={5} sx={{ color: 'text.secondary' }}>
                    {stop.kind === 'break_30m' ? '30-minute break' : '10-hour off-duty rest'},{' '}
                    {formatShort(stop.start_utc, tz)} to {formatShort(stop.end_utc, tz)}
                  </TableCell>
                </TableRow>
              )
            }
            const { cp } = row
            const key = `${route.id}:${cp.seq}`
            const isFocused = focused === key
            const detailId = `checkpoint-detail-${route.id}-${cp.seq}`
            const wind = gusts ? cp.gust_mph : cp.wind_mph
            return (
              <Fragment key={key}>
                {/* The whole row is a mouse target; the disclosure button in the first cell is
                    the keyboard/screen-reader control (table rows can't carry aria-expanded). */}
                <TableRow
                  hover
                  selected={isFocused}
                  data-key={key}
                  onClick={() => dispatch(focusCheckpoint(isFocused ? null : key))}
                  sx={{ cursor: 'pointer', '& td': isFocused ? { borderBottom: 0 } : undefined }}
                >
                  <TableCell align="right">
                    <Box
                      component="button"
                      type="button"
                      aria-expanded={isFocused}
                      aria-controls={isFocused ? detailId : undefined}
                      aria-label={`Mile ${Math.round(cp.mile)} details`}
                      sx={disclosureSx}
                    >
                      {Math.round(cp.mile)}
                    </Box>
                  </TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>
                    {formatShort(cp.eta_utc, cp.tz)}
                  </TableCell>
                  <TableCell align="right">{num(wind, 1)}</TableCell>
                  <TableCell align="right">{num(cp.rain_in_hr, 2)}</TableCell>
                  <TableCell align="right">{num(cp.snow_in_hr, 1)}</TableCell>
                  <TableCell>
                    <RiskTag level={cp.level} label={cp.level_label} />
                  </TableCell>
                </TableRow>
                {isFocused && (
                  <TableRow selected id={detailId}>
                    <TableCell colSpan={6} sx={{ pt: 0 }}>
                      <Typography variant="body2">{cp.reason}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {gusts
                          ? `Sustained wind ${num(cp.wind_mph, 1)} mph`
                          : `Gusts ${num(cp.gust_mph, 1)} mph`}
                        {cp.deciding.length > 0 &&
                          `. Deciding factor: ${cp.deciding.join(' and ')}`}
                      </Typography>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            )
          })}
        </TableBody>
      </Table>
    </Box>
  )
}
