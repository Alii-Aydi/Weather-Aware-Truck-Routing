import { createTheme } from '@mui/material/styles'

/**
 * Visual language borrowed from US road signage: Overpass (an open descendant of Highway
 * Gothic), FHWA guide-sign green for the one thing that matters most (the recommendation), and
 * quiet asphalt/concrete neutrals everywhere else so the risk colours carry the data.
 */
export const tokens = {
  signGreen: '#0b6b3d',
  signGreenDeep: '#085531',
  ink: '#1f2429',
  inkMuted: '#58616a',
  concrete: '#eceeeb',
  surface: '#ffffff',
  rule: '#d3d7d2',
  focus: '#1d5fd0',
} as const

export const theme = createTheme({
  palette: {
    mode: 'light',
    primary: { main: tokens.signGreen, dark: tokens.signGreenDeep, contrastText: '#ffffff' },
    text: { primary: tokens.ink, secondary: tokens.inkMuted },
    background: { default: tokens.concrete, paper: tokens.surface },
    divider: tokens.rule,
  },
  shape: { borderRadius: 8 },
  typography: {
    fontFamily: '"Overpass Variable", "Overpass", system-ui, -apple-system, "Segoe UI", sans-serif',
    fontSize: 14,
    h1: { fontSize: '1.0625rem', fontWeight: 800, letterSpacing: '-0.005em', lineHeight: 1.3 },
    h2: { fontSize: '1.625rem', fontWeight: 800, letterSpacing: '-0.01em', lineHeight: 1.15 },
    h3: { fontSize: '0.9375rem', fontWeight: 700, lineHeight: 1.35 },
    body1: { fontSize: '0.9375rem', lineHeight: 1.5 },
    body2: { fontSize: '0.875rem', lineHeight: 1.45 },
    caption: { fontSize: '0.8125rem', lineHeight: 1.4 },
    button: { textTransform: 'none', fontWeight: 700, letterSpacing: 0 },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: { fontFeatureSettings: '"tnum" 1, "lnum" 1' },
        ':focus-visible': { outline: `2px solid ${tokens.focus}`, outlineOffset: 2 },
        '@media (prefers-reduced-motion: reduce)': {
          '*, *::before, *::after': {
            transitionDuration: '0.01ms !important',
            animationDuration: '0.01ms !important',
          },
        },
      },
    },
    MuiPaper: { defaultProps: { elevation: 0 } },
    MuiButton: { defaultProps: { disableElevation: true } },
    MuiToggleButton: {
      styleOverrides: {
        root: {
          textTransform: 'none',
          fontWeight: 600,
          paddingTop: 5,
          paddingBottom: 5,
          color: tokens.inkMuted,
          backgroundColor: tokens.surface,
          // Selected reads like a sign legend: solid ink, white text.
          '&.Mui-selected, &.Mui-selected:hover': { backgroundColor: tokens.ink, color: '#fff' },
        },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: tokens.rule },
        head: { fontWeight: 700, color: tokens.inkMuted, backgroundColor: tokens.surface },
      },
    },
    MuiTooltip: { defaultProps: { arrow: true } },
  },
})
