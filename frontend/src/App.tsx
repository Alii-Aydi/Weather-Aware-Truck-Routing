import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'

import { useHealthQuery } from './app/api'
import { MapView } from './map/MapView'

/** Scaffold shell: full-screen map + API status. Replaced by the real layout in the UI phase. */
export default function App() {
  const { isSuccess, isError } = useHealthQuery()
  const status = isSuccess ? 'API: online' : isError ? 'API: unreachable' : 'API: connecting…'

  return (
    <Box sx={{ position: 'fixed', inset: 0 }}>
      <MapView />
      <Chip
        label={status}
        color={isSuccess ? 'success' : isError ? 'error' : 'default'}
        sx={{ position: 'absolute', top: 16, left: 16, boxShadow: 2 }}
      />
    </Box>
  )
}
