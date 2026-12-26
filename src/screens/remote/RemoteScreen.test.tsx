import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { AudioState, Favorite, TvMethod } from '../../tv/contract'
import { FAKE_APPS, createFakeTv, type FakeTv } from '../../tv/fake'
import { RemoteScreen } from './RemoteScreen'

const FAVORITES: Favorite[] = [
  { kind: 'app', id: 'netflix', title: 'Netflix', number: null, icon: FAKE_APPS[0].icon },
  { kind: 'channel', id: '1_7_1_0_0_0', title: 'Rai 1', number: '1', icon: null },
  { kind: 'input', id: 'HDMI_1', title: 'HDMI 1', number: null, icon: null },
]

type Overrides = {
  tv?: FakeTv
  audio?: AudioState
  favorites?: Favorite[]
}

function setup(overrides: Overrides = {}) {
  const tv = overrides.tv ?? createFakeTv({ paired: true })
  const handlers = {
    onOpenNumbers: vi.fn(),
    onOpenKeyboard: vi.fn(),
    onOpenInputs: vi.fn(),
    onEditFavorites: vi.fn(),
    onAddFavorite: vi.fn(),
    onOpenTvInfo: vi.fn(),
  }
  const props = (audio: AudioState, favorites: Favorite[]) => (
    <RemoteScreen
      tv={tv}
      tvName="TV salotto"
      state="connected"
      audio={audio}
      favorites={favorites}
      {...handlers}
    />
  )
  const audio = overrides.audio ?? { volume: 14, muted: false }
  const favorites = overrides.favorites ?? FAVORITES
  const view = render(props(audio, favorites))
  return {
    tv,
    handlers,
    rerender: (next: AudioState, nextFavorites: Favorite[] = favorites) => view.rerender(props(next, nextFavorites)),
  }
}

const pointer = (id: number) => ({ pointerId: id, button: 0, pointerType: 'touch', isPrimary: true })
let nextPointer = 1

/** A short finger tap, as on the phone: press, release, then the click that follows. */
function tap(element: HTMLElement) {
  const id = nextPointer++
  fireEvent.pointerDown(element, pointer(id))
  fireEvent.pointerUp(element, pointer(id))
  fireEvent.click(element, { detail: 1 })
}

/** Keeps the finger down for `ms` milliseconds, then lifts it. */
async function hold(element: HTMLElement, ms: number) {
  const id = nextPointer++
  fireEvent.pointerDown(element, pointer(id))
  await new Promise((resolve) => setTimeout(resolve, ms))
  fireEvent.pointerUp(element, pointer(id))
  fireEvent.click(element, { detail: 1 })
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })

const callsOf = (tv: FakeTv, method: TvMethod) => tv.calls.filter((c) => c.method === method)

test('telecomando: tasti di navigazione', async () => {
  const { tv } = setup()

  const expected: [string, string][] = [
    ['Su', 'UP'],
    ['Giù', 'DOWN'],
    ['Sinistra', 'LEFT'],
    ['Destra', 'RIGHT'],
    ['OK', 'ENTER'],
    ['Indietro', 'BACK'],
    ['Home', 'HOME'],
  ]
  for (const [name] of expected) tap(button(name))

  await waitFor(() => expect(callsOf(tv, 'key').map((c) => c.args[0])).toEqual(expected.map(([, key]) => key)))

  // The arrows repeat while held; OK does not.
  const before = callsOf(tv, 'key').length
  await hold(button('Su'), 700)
  await waitFor(() => expect(callsOf(tv, 'key').length - before).toBeGreaterThanOrEqual(2))
  expect(callsOf(tv, 'key').slice(before).every((c) => c.args[0] === 'UP')).toBe(true)

  const beforeOk = callsOf(tv, 'key').length
  await hold(button('OK'), 700)
  await waitFor(() => expect(callsOf(tv, 'key').length - beforeOk).toBe(1))
  expect(callsOf(tv, 'key').at(-1)?.args).toEqual(['ENTER'])
})

test('telecomando: apre le impostazioni della tv', async () => {
  const { tv } = setup()

  tap(button('Impostazioni della TV'))

  await waitFor(() => expect(callsOf(tv, 'key').map((c) => c.args[0])).toEqual(['MENU']))
})

test('telecomando: mostra volume e muto', () => {
  const { rerender } = setup({ audio: { volume: 14, muted: false } })

  expect(screen.getByText('14')).toBeInTheDocument()
  expect(button('Muto')).toHaveAttribute('aria-pressed', 'false')

  // A new volume replaces the old one.
  rerender({ volume: 15, muted: false })
  expect(screen.getByText('15')).toBeInTheDocument()
  expect(screen.queryByText('14')).not.toBeInTheDocument()
  expect(button('Muto')).toHaveAttribute('aria-pressed', 'false')

  // Muted: the Muto key stays lit and the volume box says so.
  rerender({ volume: 15, muted: true })
  expect(button('Muto')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('15')).toBeInTheDocument()
  expect(screen.getAllByText('Muto').length).toBeGreaterThanOrEqual(2)

  rerender({ volume: 15, muted: false })
  expect(button('Muto')).toHaveAttribute('aria-pressed', 'false')
})

test('telecomando: comanda volume e muto', async () => {
  const { tv, rerender } = setup({ audio: { volume: 14, muted: false } })

  tap(button('Alza il volume'))
  await waitFor(() => expect(callsOf(tv, 'volumeUp')).toHaveLength(1))
  tap(button('Abbassa il volume'))
  await waitFor(() => expect(callsOf(tv, 'volumeDown')).toHaveLength(1))

  // Muto turns the sound off, and on again when the TV is muted.
  tap(button('Muto'))
  await waitFor(() => expect(callsOf(tv, 'setMute').map((c) => c.args)).toEqual([[true]]))
  rerender({ volume: 14, muted: true })
  tap(button('Muto'))
  await waitFor(() => expect(callsOf(tv, 'setMute').map((c) => c.args)).toEqual([[true], [false]]))

  // Volume repeats while held; Muto does not.
  await hold(button('Alza il volume'), 700)
  await waitFor(() => expect(callsOf(tv, 'volumeUp').length).toBeGreaterThanOrEqual(3))
  await hold(button('Muto'), 700)
  await waitFor(() => expect(callsOf(tv, 'setMute')).toHaveLength(3))
})

test('telecomando: cambio canale', async () => {
  const { tv } = setup()

  tap(button('Canale su'))
  await waitFor(() => expect(callsOf(tv, 'channelUp')).toHaveLength(1))
  expect(callsOf(tv, 'channelDown')).toHaveLength(0)

  tap(button('Canale giù'))
  await waitFor(() => expect(callsOf(tv, 'channelDown')).toHaveLength(1))
  expect(callsOf(tv, 'channelUp')).toHaveLength(1)

  // Channel keys do not repeat.
  await hold(button('Canale su'), 700)
  await waitFor(() => expect(callsOf(tv, 'channelUp')).toHaveLength(2))
})

test('telecomando: spegne la tv', async () => {
  const { tv } = setup()

  tap(button('Spegni la TV'))

  // Straight to the TV: no confirmation in between.
  await waitFor(() => expect(callsOf(tv, 'powerOff')).toHaveLength(1))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
})

test('telecomando: apre un preferito', async () => {
  const { tv } = setup()

  tap(button(/Netflix/))
  await waitFor(() => expect(callsOf(tv, 'launchApp').map((c) => c.args)).toEqual([['netflix']]))

  tap(button(/Rai 1/))
  await waitFor(() => expect(callsOf(tv, 'openChannel').map((c) => c.args)).toEqual([['1_7_1_0_0_0']]))

  tap(button(/HDMI 1/))
  await waitFor(() => expect(callsOf(tv, 'switchInput').map((c) => c.args)).toEqual([['HDMI_1']]))

  expect(callsOf(tv, 'launchApp')).toHaveLength(1)
  expect(callsOf(tv, 'openChannel')).toHaveLength(1)
})

test('telecomando: nessun preferito', () => {
  const { handlers } = setup({ favorites: [] })

  expect(screen.getByText('Nessun preferito')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Netflix/ })).not.toBeInTheDocument()

  tap(button(/Aggiungi preferito/))
  expect(handlers.onAddFavorite).toHaveBeenCalledTimes(1)
  expect(handlers.onEditFavorites).not.toHaveBeenCalled()
})

test('telecomando: comando fallito', async () => {
  const tv = createFakeTv({ paired: true })
  tv.fail('key')
  tv.fail('launchApp')
  setup({ tv })

  // A key that fails shows a notice.
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  tap(button('Home'))
  expect(await screen.findByRole('alert')).toBeInTheDocument()

  // A favorite that fails shows a notice with Riprova, which tries again.
  tap(button(/Netflix/))
  const retry = await screen.findByRole('button', { name: 'Riprova' })
  expect(retry.closest('[role="alert"]')).not.toBeNull()
  expect(callsOf(tv, 'launchApp')).toHaveLength(1)

  tv.recover('launchApp')
  tap(within(retry.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Riprova' }))
  await waitFor(() => expect(callsOf(tv, 'launchApp').map((c) => c.args)).toEqual([['netflix'], ['netflix']]))
})
