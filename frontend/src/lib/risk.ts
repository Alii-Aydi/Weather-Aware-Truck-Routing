/**
 * Labels and colours only. The thresholds that decide a level live in backend/domain/risk.py;
 * the API sends levels (and legend thresholds), and this file never re-derives them.
 *
 * Palette validated with the dataviz skill's checker (all-pairs, light surface): worst CVD pair
 * deltaE 8.2, normal-vision floor 16.0. Amber sits below 3:1 on light surfaces, so a level colour
 * always travels with its text label (chips, tooltips, legend, table).
 */
import type { RiskLevel } from '../app/types'

export const RISK_LEVELS: RiskLevel[] = [0, 1, 2, 3, 4]

export const RISK_LABELS: Record<RiskLevel, string> = {
  0: 'Low',
  1: 'Moderate',
  2: 'High',
  3: 'Severe',
  4: 'No Travel',
}

export const RISK_HEX: Record<RiskLevel, string> = {
  0: '#1a9873',
  1: '#d9a400',
  2: '#e85d04',
  3: '#b80f6b',
  4: '#603a9c',
}

export const UNKNOWN_HEX = '#9aa1a8'

export type RGB = [number, number, number]

export function hexToRgb(hex: string): RGB {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export const RISK_RGB = Object.fromEntries(
  RISK_LEVELS.map((level) => [level, hexToRgb(RISK_HEX[level])]),
) as Record<RiskLevel, RGB>
const UNKNOWN_RGB = hexToRgb(UNKNOWN_HEX)

export function riskHex(level: RiskLevel | null): string {
  return level === null ? UNKNOWN_HEX : RISK_HEX[level]
}

export function riskRgb(level: RiskLevel | null): RGB {
  return level === null ? UNKNOWN_RGB : RISK_RGB[level]
}

export function riskLabel(level: RiskLevel | null): string {
  return level === null ? 'Unknown' : RISK_LABELS[level]
}
