import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { Favorite, TvApp, TvMethod } from '../../tv/contract'
import { FAKE_APPS, createFakeTv, type FakeTv } from '../../tv/fake'
import { AppsScreen } from './AppsScreen'

type Overrides = {
  tv?: FakeTv
  favorites?: Favorite[]
}

function setup(overrides: Overrides = {}) {
  const tv = overrides.tv ?? createFakeTv({ paired: true })
  const handlers = {
    onFavoritesChange: vi.fn(),
    onEditFavorites: vi.fn(),
  }
  render(<AppsScreen tv={tv} favorites={overrides.favorites ?? []} {...handlers} />)
  return { tv, handlers }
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

const callsOf = (tv: FakeTv, method: TvMethod) => tv.calls.filter((c) => c.method === method)

const appButton = (title: string) => screen.findByRole('button', { name: title })

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const NOW = FAKE_APPS.find((a) => a.title === 'NOW') as TvApp
const DAZN = FAKE_APPS.find((a) => a.title === 'DAZN') as TvApp
const nowFavorite: Favorite = { kind: 'app', id: NOW.id, title: 'NOW', number: null, icon: NOW.icon }

test('app: elenco dalla tv', async () => {
  const apps: TvApp[] = [
    FAKE_APPS[0],
    FAKE_APPS[2],
    { id: 'com.example.senza-icona', title: 'Zattoo', icon: null },
  ]
  const { tv } = setup({ tv: createFakeTv({ paired: true, apps }) })

  // Every app the TV sent, each with its own icon.
  for (const app of apps.slice(0, 2)) {
    const button = await appButton(app.title)
    const img = button.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe(app.icon)
  }
  // Without an icon the app is still listed.
  expect(await appButton('Zattoo')).toBeInTheDocument()

  // Only what the TV sent: no app from elsewhere.
  expect(screen.queryByRole('button', { name: 'Disney+' })).not.toBeInTheDocument()
  expect(callsOf(tv, 'listApps').length).toBeGreaterThanOrEqual(1)
  expect(callsOf(tv, 'launchApp')).toHaveLength(0)
})

test('app: caricamento', async () => {
  const tv = createFakeTv({ paired: true })
  const pending = deferred<TvApp[]>()
  tv.listApps = vi.fn(() => pending.promise)
  setup({ tv })

  // While the TV has not answered: the loading placeholder, no app yet.
  expect(await screen.findByText('Leggo le app dalla TV')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Netflix' })).not.toBeInTheDocument()
  expect(screen.queryByText('Nessuna app dalla TV')).not.toBeInTheDocument()

  // The answer replaces the placeholder with the apps.
  pending.resolve(FAKE_APPS.map((a) => ({ ...a })))
  expect(await appButton('Netflix')).toBeInTheDocument()
  expect(screen.queryByText('Leggo le app dalla TV')).not.toBeInTheDocument()
})

test('app: apertura con un tocco', async () => {
  const { tv, handlers } = setup()

  tap(await appButton('YouTube'))
  await waitFor(() => expect(callsOf(tv, 'launchApp').map((c) => c.args)).toEqual([['youtube.leanback.v4']]))

  tap(await appButton('RaiPlay'))
  await waitFor(() =>
    expect(callsOf(tv, 'launchApp').map((c) => c.args)).toEqual([['youtube.leanback.v4'], ['it.rai.raiplay']]),
  )

  // A tap opens the app straight away: no sheet, no favorites change.
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(handlers.onFavoritesChange).not.toHaveBeenCalled()
})

test('app: errore con riprova', async () => {
  const tv = createFakeTv({ paired: true })
  tv.fail('launchApp')
  setup({ tv })

  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  tap(await appButton('DAZN'))

  // The notice names the app and offers Riprova.
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('La TV non ha aperto DAZN.')
  const retry = within(alert).getByRole('button', { name: 'Riprova' })
  expect(callsOf(tv, 'launchApp')).toHaveLength(1)

  // Riprova tries the same app again.
  tv.recover('launchApp')
  tap(retry)
  await waitFor(() => expect(callsOf(tv, 'launchApp').map((c) => c.args)).toEqual([[DAZN.id], [DAZN.id]]))
})

test('app: elenco vuoto', async () => {
  const tv = createFakeTv({ paired: true })
  const answers: TvApp[][] = [[], FAKE_APPS.map((a) => ({ ...a }))]
  const listApps = vi.fn(() => Promise.resolve(answers.shift() ?? []))
  tv.listApps = listApps
  setup({ tv })

  // The TV sent no app: it says so and offers to read the list again.
  expect(await screen.findByText('Nessuna app dalla TV')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Netflix' })).not.toBeInTheDocument()
  const again = screen.getByRole('button', { name: 'Leggi di nuovo' })
  const before = listApps.mock.calls.length

  tap(again)

  // A new read, whose apps replace the empty message.
  await waitFor(() => expect(listApps.mock.calls.length).toBe(before + 1))
  expect(await appButton('Netflix')).toBeInTheDocument()
  expect(screen.queryByText('Nessuna app dalla TV')).not.toBeInTheDocument()
})

test('app: preferito dalla pressione lunga', async () => {
  // Not among the favorites: the long press offers to add it.
  const first = setup({ favorites: [] })
  await hold(await appButton('NOW'), 700)

  const sheet = await screen.findByRole('dialog', { name: 'NOW' })
  expect(within(sheet).queryByRole('button', { name: /Togli dai preferiti/ })).not.toBeInTheDocument()
  // The long press does not open the app.
  expect(callsOf(first.tv, 'launchApp')).toHaveLength(0)

  fireEvent.click(within(sheet).getByRole('button', { name: /Aggiungi ai preferiti/ }))
  await waitFor(() => expect(first.handlers.onFavoritesChange).toHaveBeenCalledWith([nowFavorite]))
  expect(callsOf(first.tv, 'launchApp')).toHaveLength(0)
})

test('app: preferito dalla pressione lunga (già tra i preferiti)', async () => {
  // Already a favorite: the long press offers to remove it.
  const netflix: Favorite = { kind: 'app', id: 'netflix', title: 'Netflix', number: null, icon: FAKE_APPS[0].icon }
  const { tv, handlers } = setup({ favorites: [netflix, nowFavorite] })
  await hold(await appButton('NOW'), 700)

  const sheet = await screen.findByRole('dialog', { name: 'NOW' })
  expect(within(sheet).queryByRole('button', { name: /Aggiungi ai preferiti/ })).not.toBeInTheDocument()

  fireEvent.click(within(sheet).getByRole('button', { name: /Togli dai preferiti/ }))
  await waitFor(() => expect(handlers.onFavoritesChange).toHaveBeenCalledWith([netflix]))
  expect(callsOf(tv, 'launchApp')).toHaveLength(0)
})
