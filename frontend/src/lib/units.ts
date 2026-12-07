/** "1,234": rounded, with thousands separators. */
const wholeNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

export const formatMiles = (mi: number) => `${wholeNumber.format(mi)} mi`
export const formatPounds = (lb: number) => `${wholeNumber.format(lb)} lb`

/** Values arrive already rounded to display precision (the classifier used the same numbers). */
export const formatWind = (mph: number | null) => (mph === null ? '—' : `${mph.toFixed(1)} mph`)
export const formatRain = (inHr: number | null) =>
  inHr === null ? '—' : `${inHr.toFixed(2)} in/hr`
export const formatSnow = (inHr: number | null) =>
  inHr === null ? '—' : `${inHr.toFixed(1)} in/hr`

/** Miles shown in tenths when small, whole numbers otherwise. */
export function formatRiskMiles(mi: number): string {
  if (mi === 0) return '0 mi'
  return mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi)} mi`
}
