import { configureStore } from '@reduxjs/toolkit'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '../../app/api'
import type { Place } from '../../app/types'
import { setDraftPlace, swapDraft, uiSlice } from '../../app/uiSlice'
import { dropPin } from './dropPin'

function makeStore() {
  return configureStore({
    reducer: { [api.reducerPath]: api.reducer, ui: uiSlice.reducer },
    middleware: (getDefault) => getDefault().concat(api.middleware),
  })
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** /api/reverse-geocode answers held until the test releases them, in any order. */
function heldLookups() {
  const pending: { lat: number; release: (response: Response) => void }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (request: Request) =>
        new Promise<Response>((release) => {
          pending.push({ lat: Number(new URL(request.url).searchParams.get('lat')), release })
        }),
    ),
  )
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  // RTK Query calls fetch a few ticks after the request is dispatched.
  const request = async (index: number) => {
    for (let tick = 0; tick < 20 && !pending[index]; tick++) await settle()
    return pending[index]!
  }
  return {
    /** The number of lookups sent, once at least `atLeast` have gone out. */
    async sent(atLeast: number) {
      await request(atLeast - 1)
      return pending.length
    },
    async name(index: number, label: string) {
      const { lat, release } = await request(index)
      release(json({ label, lat, lon: 0, kind: 'Pin', tz: 'America/Chicago' }))
      await settle()
    },
    async fail(index: number) {
      ;(await request(index)).release(json({ detail: 'TomTom timed out.' }, 502))
      await settle()
    },
  }
}

const DENVER: Place = { label: 'Denver, CO', lat: 39.74, lon: -104.99, tz: 'America/Denver' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('dropPin', () => {
  it('fills From, then To, then moves To; each pin is named once its address arrives', async () => {
    const store = makeStore()
    const lookups = heldLookups()

    const first = store.dispatch(dropPin(-101.8, 35.2))
    expect(store.getState().ui.draft.origin?.label).toBe('35.2000, -101.8000') // at once
    await lookups.name(0, 'Amarillo, TX')
    await first
    const second = store.dispatch(dropPin(-97.33, 32.75))
    await lookups.name(1, 'Fort Worth, TX')
    await second
    const third = store.dispatch(dropPin(-96.8, 32.78))
    await lookups.name(2, 'Dallas, TX')
    await third

    const { origin, destination } = store.getState().ui.draft
    expect(origin).toMatchObject({ label: 'Amarillo, TX', lat: 35.2, lon: -101.8 })
    expect(origin?.tz).toBe('America/Chicago')
    expect(destination).toMatchObject({ label: 'Dallas, TX', lat: 32.78, lon: -96.8 })
  })

  it('keeps the coordinates when the address lookup fails', async () => {
    const store = makeStore()
    const lookups = heldLookups()

    const drop = store.dispatch(dropPin(-101.8, 35.2))
    await lookups.fail(0)
    await drop

    expect(store.getState().ui.draft.origin).toMatchObject({
      label: '35.2000, -101.8000',
      lat: 35.2,
      lon: -101.8,
    })
  })

  it('never lets a late answer rename a pin that has since moved', async () => {
    const store = makeStore()
    const lookups = heldLookups()

    const before = store.dispatch(dropPin(-101.8, 35.2, 'origin'))
    const after = store.dispatch(dropPin(-101.9, 35.3, 'origin')) // dragged before the 1st answer
    expect(await lookups.sent(2)).toBe(2) // one per pin position, nothing deduplicated away
    await lookups.name(1, 'Where it was dragged')
    await lookups.name(0, 'Where it used to be')
    await Promise.all([before, after])

    expect(store.getState().ui.draft.origin).toMatchObject({
      label: 'Where it was dragged',
      lat: 35.3,
    })
  })

  it('names the pin in whichever field it ends up in after a swap', async () => {
    const store = makeStore()
    const lookups = heldLookups()

    const drop = store.dispatch(dropPin(-101.8, 35.2))
    store.dispatch(setDraftPlace({ role: 'destination', place: DENVER }))
    store.dispatch(swapDraft())
    await lookups.name(0, 'Amarillo, TX')
    await drop

    const { origin, destination } = store.getState().ui.draft
    expect(origin).toEqual(DENVER)
    expect(destination?.label).toBe('Amarillo, TX')
  })
})
