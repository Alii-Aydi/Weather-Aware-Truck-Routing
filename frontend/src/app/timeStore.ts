/**
 * The slider's "hours after departure", kept outside React and Redux on purpose.
 *
 * Scrubbing and playback change this value up to 60 times a second. Subscribers (the deck.gl
 * layers and the time readout) update imperatively, so the hot path triggers no React render and
 * no network request.
 */
export const MAX_HOUR = 48

type Listener = (hour: number) => void

let hour = 0
const listeners = new Set<Listener>()

export const timeStore = {
  get: (): number => hour,
  set(next: number): void {
    const clamped = Math.min(MAX_HOUR, Math.max(0, next))
    if (clamped === hour) return
    hour = clamped
    for (const listener of listeners) listener(hour)
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

/**
 * Opacities that crossfade two stacked frames exactly (see heatmapLayers).
 *
 * The frame underneath only shows through the part the top frame leaves uncovered, so it
 * contributes `under * (1 - over)`. Dividing by `(1 - over)` makes the two frames contribute
 * `base * (1 - t)` and `base * t`: the total never dims or brightens mid-fade.
 */
export function crossfade(base: number, t: number): { under: number; over: number } {
  const over = base * t
  const under = over >= 1 ? 0 : (base * (1 - t)) / (1 - over)
  return { under, over }
}
