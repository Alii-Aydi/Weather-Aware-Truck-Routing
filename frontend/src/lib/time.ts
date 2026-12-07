/** Times are shown in the zone where they happen (checkpoint, origin), never the browser's. */

const formatters = new Map<string, Intl.DateTimeFormat>()

type Style = 'full' | 'short' | 'time'

const STYLES: Record<Style, Intl.DateTimeFormatOptions> = {
  full: { weekday: 'short', month: 'short', day: 'numeric' },
  short: { weekday: 'short' },
  time: {},
}

function formatter(timeZone: string, style: Style): Intl.DateTimeFormat {
  const key = `${timeZone}|${style}`
  let f = formatters.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      ...STYLES[style],
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    })
    formatters.set(key, f)
  }
  return f
}

const toDate = (value: string | number | Date) => (value instanceof Date ? value : new Date(value))

/** "Tue, Dec 8, 2:05 PM CST" (or "2:05 PM CST" without the day). */
export function formatLocal(iso: string | number | Date, timeZone: string, withDay = true): string {
  return formatter(timeZone, withDay ? 'full' : 'time').format(toDate(iso))
}

/** "Tue 2:05 PM CST": compact, for tables. */
export function formatShort(iso: string | number | Date, timeZone: string): string {
  return formatter(timeZone, 'short').format(toDate(iso)).replace(',', '')
}

/** "Central Standard Time" for a zone, used to label the departure input. */
export function zoneName(timeZone: string, at: Date = new Date()): string {
  const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'long' })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName')
  return part?.value ?? timeZone
}

/** "18 min", "12 h 05 min". */
export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

/** Elapsed time since departure: "T+0", "T+45m", "T+5h20". */
export function formatElapsed(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes === 0) return 'T+0'
  if (minutes < 60) return `T+${minutes}m`
  const rest = minutes % 60
  return `T+${Math.floor(minutes / 60)}h${rest ? String(rest).padStart(2, '0') : ''}`
}

/** Value for <input type="datetime-local"> showing "now" at the given zone. */
export function localInputValue(date: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  )
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}
