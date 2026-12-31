import { __raf } from '@react-spring/rafz'
import { Globals } from '@react-spring/web'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { initialFavorites } from './favorites/rules'
import type { ConnectionState, Favorite, TvMethod } from './tv/contract'
import { FAKE_APPS, FAKE_INPUTS, createFakeTv, type FakeTv } from './tv/fake'

/** The favorites proposed on the first run, from the apps and inputs of the fake TV. */
const INITIAL: Favorite[] = initialFavorites(FAKE_APPS, FAKE_INPUTS)

const spotify = FAKE_APPS.find((a) => a.title === 'Spotify')!
const SPOTIFY: Favorite = { kind: 'app', id: spotify.id, title: spotify.title, number: null, icon: spotify.icon }

const PAIRING_HEADING = /Cerco la TV sul wifi|Quale TV vuoi comandare\?/

const callsOf = (tv: FakeTv, method: TvMethod) => tv.calls.filter((c) => c.method === method)

/** Lets pending promises and timers of the app run. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))

/**
 * Mounts the app on the fake TV, then repeats the TV's current state once:
 * the real TV notifies its state when the app subscribes, the fake one only on changes.
 */
function mount(tv: FakeTv) {
  const view = render(<App tv={tv} />)
  act(() => tv.setState(tv.state))
  return view
}

const setState = (tv: FakeTv, state: ConnectionState) => act(() => tv.setState(state))

/** The remote with live keys: the status screens show it switched off. */
const remoteShown = () =>
  waitFor(() => expect(screen.getByRole('button', { name: 'Spegni la TV' })).toBeEnabled())

/** Titles of the favorites on the remote, in order, with Modifica at the end. */
const favoriteNames = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('.preferito .preferito-nome')).map((el) => el.textContent)

const tab = (name: 'Telecomando' | 'App' | 'Canali') =>
  within(screen.getByRole('navigation', { name: 'Sezioni' })).getByRole('button', { name })

const pointer = { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true }

/** Keeps the finger on `element` until the item sheet `sheetName` opens, then lifts it. */
async function holdUntilSheet(element: HTMLElement, sheetName: string) {
  fireEvent.pointerDown(element, pointer)
  const sheet = await screen.findByRole('dialog', { name: sheetName }, { timeout: 2000 })
  fireEvent.pointerUp(element, pointer)
  fireEvent.click(element, { detail: 1 })
  return sheet
}

function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value === 'hidden' })
}

/** Gives the sheet panel a real height, as in a browser: with 0 px (plain jsdom) the exit is immediate. */
function giveHeight(px: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(px)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(px)
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(px)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 400,
    bottom: px,
    width: 400,
    height: px,
    toJSON: () => ({}),
  } as DOMRect)
}

/** Waits until the sheet has risen to its open position and the spring loop is idle again. */
async function entered(dialog: HTMLElement) {
  await waitFor(() => expect(dialog.style.transform).toBe('translateY(0px)'), { timeout: 3000 })
  await settle()
}

/** From now on the springs move only on demand: an exit that starts stays where it is. */
function holdMotion() {
  Globals.assign({ frameLoop: 'demand' })
}

/** The springs move on every frame again; whatever was held is dropped. */
function releaseMotion() {
  Globals.assign({ frameLoop: 'always' })
  __raf.clear()
}

/** A TV answer that arrives when the test says so. */
function deferred() {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  releaseMotion()
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'visibilityState')
  Reflect.deleteProperty(document, 'hidden')
})

test('fogli: una risposta in ritardo non chiude il foglio nuovo', async () => {
  giveHeight(600)
  const user = userEvent.setup()

  // Ingressi: a switch is under way when the sheet is closed, and Numeri opens during the exit.
  const tv = createFakeTv({ paired: true, favorites: INITIAL })
  const switching = deferred()
  const switchInput = tv.switchInput
  tv.switchInput = (id) => switching.promise.then(() => switchInput(id))
  const view = mount(tv)
  await remoteShown()
  await user.click(screen.getByRole('button', { name: 'Ingressi' }))
  const inputs = await screen.findByRole('dialog', { name: 'Ingressi' })
  const hdmi2 = await within(inputs).findByRole('button', { name: /HDMI 2/ })
  await entered(inputs)

  holdMotion()
  await user.click(hdmi2)
  await user.click(within(inputs).getByRole('button', { name: 'Chiudi' }))
  await settle()
  expect(screen.queryByRole('dialog', { name: 'Ingressi' })).not.toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Ingressi', hidden: true })).toBe(inputs)
  expect(document.querySelector('.velo')).not.toBeNull()

  await user.click(screen.getByRole('button', { name: 'Numeri' }))
  const numbers = await screen.findByRole('dialog', { name: 'Numeri' })

  // The TV answers now: Numeri stays open.
  await act(async () => {
    switching.resolve()
    await switching.promise
  })
  await settle()
  expect(callsOf(tv, 'switchInput')).toEqual([{ method: 'switchInput', args: ['HDMI_2'] }])
  expect(screen.getByRole('dialog', { name: 'Numeri' })).toBe(numbers)
  view.unmount()
  releaseMotion()

  // The sheet of an app: closed during «Apri sulla TV», and the sheet of another app opens.
  const other = createFakeTv({ paired: true, favorites: INITIAL })
  const launching = deferred()
  const launchApp = other.launchApp
  other.launchApp = (id) => launching.promise.then(() => launchApp(id))
  mount(other)
  await remoteShown()
  await user.click(tab('App'))
  const spotifySheet = await holdUntilSheet(await screen.findByRole('button', { name: /Spotify/ }), 'Spotify')
  await entered(spotifySheet)

  holdMotion()
  await user.click(within(spotifySheet).getByRole('button', { name: /Apri sulla TV/ }))
  await user.click(within(spotifySheet).getByRole('button', { name: 'Chiudi' }))
  await settle()
  expect(screen.queryByRole('dialog', { name: 'Spotify' })).not.toBeInTheDocument()
  expect(document.querySelector('.velo')).not.toBeNull()

  const netflix = await holdUntilSheet(screen.getByRole('button', { name: /Netflix/ }), 'Netflix')

  // The TV opens Spotify now: the sheet of Netflix stays open.
  await act(async () => {
    launching.resolve()
    await launching.promise
  })
  await settle()
  expect(callsOf(other, 'launchApp').map((c) => c.args[0])).toContain(spotify.id)
  expect(screen.getByRole('dialog', { name: 'Netflix' })).toBe(netflix)
  // Two whole scenarios with real waits: more than the default 5 s on a busy machine.
}, 15_000)

test('app montata: una schermata per ogni stato', async () => {
  // No TV paired yet: the pairing.
  const first = mount(createFakeTv())
  expect(await screen.findByRole('heading', { name: PAIRING_HEADING })).toBeInTheDocument()
  first.unmount()

  const tv = createFakeTv({ paired: true, favorites: INITIAL })
  mount(tv)
  await remoteShown()
  expect(screen.queryByRole('heading', { name: PAIRING_HEADING })).not.toBeInTheDocument()

  // A dropped connection: the remote stays where it is, switched off.
  setState(tv, 'reconnecting')
  expect(await screen.findByText('Riconnessione')).toBeInTheDocument()
  for (const name of ['OK', 'Alza il volume', 'Scrivi', 'Netflix', 'Modifica', 'Spegni la TV']) {
    expect(screen.getByRole('button', { name })).toBeDisabled()
  }

  setState(tv, 'connecting')
  expect(await screen.findByRole('heading', { name: 'Mi collego alla TV' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Spegni la TV' })).toBeDisabled()

  setState(tv, 'off')
  expect(await screen.findByRole('heading', { name: 'La TV sembra spenta' })).toBeInTheDocument()
  expect(screen.queryByText('Mi collego alla TV')).not.toBeInTheDocument()

  setState(tv, 'waking')
  expect(await screen.findByRole('heading', { name: 'Accendo la TV' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'La TV sembra spenta' })).not.toBeInTheDocument()

  setState(tv, 'unreachable')
  expect(await screen.findByRole('heading', { name: 'Non trovo la TV in rete' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Accendo la TV' })).not.toBeInTheDocument()

  setState(tv, 'connected')
  await remoteShown()
  expect(screen.queryByRole('heading', { name: 'Non trovo la TV in rete' })).not.toBeInTheDocument()

  // The TV was forgotten: back to the pairing.
  setState(tv, 'unpaired')
  expect(await screen.findByRole('heading', { name: PAIRING_HEADING })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Spegni la TV' })).not.toBeInTheDocument()
})

test('app montata: ripresa in primo piano', async () => {
  const tv = createFakeTv({ paired: true, favorites: INITIAL })
  mount(tv)
  await remoteShown()
  await settle()
  const before = callsOf(tv, 'resume').length

  // Going to the background asks nothing.
  setVisibility('hidden')
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await settle()
  expect(callsOf(tv, 'resume')).toHaveLength(before)

  // Back in the foreground: one resume, even if the window also gets the focus.
  setVisibility('visible')
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await waitFor(() => expect(callsOf(tv, 'resume')).toHaveLength(before + 1))
  await settle()
  expect(callsOf(tv, 'resume')).toHaveLength(before + 1)
})

test('app montata: ogni apertura del telecomando', async () => {
  const user = userEvent.setup()
  const tv = createFakeTv({ paired: true, favorites: INITIAL })
  const view = mount(tv)
  await remoteShown()

  // Numeri: the number sheet over the remote.
  await user.click(screen.getByRole('button', { name: 'Numeri' }))
  const numbers = await screen.findByRole('dialog', { name: 'Numeri' })
  await user.click(within(numbers).getByRole('button', { name: 'Chiudi' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

  // Ingressi: the inputs sheet.
  await user.click(screen.getByRole('button', { name: 'Ingressi' }))
  const inputs = await screen.findByRole('dialog', { name: 'Ingressi' })
  await user.click(within(inputs).getByRole('button', { name: 'Chiudi' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

  // Modifica: the favorites editor, Fatto goes back to the remote.
  await user.click(screen.getByRole('button', { name: 'Modifica' }))
  expect(await screen.findByRole('heading', { name: 'Preferiti' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Fatto' }))
  await remoteShown()
  expect(screen.queryByRole('heading', { name: 'Preferiti' })).not.toBeInTheDocument()

  // The TV name: La tua TV, Indietro goes back to the remote.
  await user.click(screen.getByRole('button', { name: /TV salotto/ }))
  const tvInfo = await screen.findByRole('heading', { name: 'La tua TV' })
  await user.click(within(tvInfo.closest('header')!).getByRole('button', { name: 'Indietro' }))
  await remoteShown()
  expect(screen.queryByRole('heading', { name: 'La tua TV' })).not.toBeInTheDocument()

  // The three tabs.
  await user.click(tab('App'))
  expect(await screen.findByRole('heading', { name: 'App' })).toBeInTheDocument()
  expect(tab('App')).toHaveAttribute('aria-current', 'page')
  await user.click(tab('Canali'))
  expect(await screen.findByRole('heading', { name: 'Canali' })).toBeInTheDocument()
  expect(tab('Canali')).toHaveAttribute('aria-current', 'page')
  await user.click(tab('Telecomando'))
  await remoteShown()
  expect(tab('Telecomando')).toHaveAttribute('aria-current', 'page')
  expect(screen.queryByRole('heading', { name: 'Canali' })).not.toBeInTheDocument()

  // Canali in the Numeri sheet: the sheet closes and the Canali tab opens.
  await user.click(screen.getByRole('button', { name: 'Numeri' }))
  const again = await screen.findByRole('dialog', { name: 'Numeri' })
  await user.click(within(again).getByRole('button', { name: 'Canali' }))
  expect(await screen.findByRole('heading', { name: 'Canali' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(tab('Canali')).toHaveAttribute('aria-current', 'page')

  // Modifica preferiti in the sheet of an app, with every place taken: the favorites editor.
  await user.click(tab('App'))
  const tile = await screen.findByRole('button', { name: /Spotify/ })
  const sheet = await holdUntilSheet(tile, 'Spotify')
  await user.click(within(sheet).getByRole('button', { name: /Modifica preferiti/ }))
  expect(await screen.findByRole('heading', { name: 'Preferiti' })).toBeInTheDocument()
  view.unmount()

  // Aggiungi preferito, on a remote without favorites.
  const empty = createFakeTv({ paired: true, favorites: [] })
  mount(empty)
  await remoteShown()
  await user.click(await screen.findByRole('button', { name: /Aggiungi preferito/ }))
  expect(await screen.findByRole('heading', { name: 'Aggiungi preferito' })).toBeInTheDocument()
})

test('preferiti iniziali salvati alla prima lettura riuscita', async () => {
  const tv = createFakeTv({ paired: true })
  const { container } = mount(tv)

  await waitFor(() => expect(callsOf(tv, 'saveFavorites').length).toBeGreaterThan(0))
  for (const call of callsOf(tv, 'saveFavorites')) expect(call.args[0]).toEqual(INITIAL)
  expect(callsOf(tv, 'listApps').length).toBeGreaterThan(0)
  expect(callsOf(tv, 'listInputs').length).toBeGreaterThan(0)

  // The remote shows them, in order.
  await waitFor(() => expect(favoriteNames(container)).toEqual([...INITIAL.map((f) => f.title), 'Modifica']))
})

test('preferiti iniziali non salvati se la lettura fallisce', async () => {
  for (const method of ['listApps', 'listInputs'] as const) {
    const tv = createFakeTv({ paired: true })
    tv.fail(method)
    const view = mount(tv)

    await waitFor(() => expect(callsOf(tv, method).length).toBeGreaterThan(0))
    await settle()
    expect(callsOf(tv, 'saveFavorites')).toEqual([])

    // The next connection reads again and, this time, saves.
    tv.recover(method)
    const reads = callsOf(tv, method).length
    setState(tv, 'reconnecting')
    setState(tv, 'connected')
    await waitFor(() => expect(callsOf(tv, 'saveFavorites').length).toBeGreaterThan(0))
    expect(callsOf(tv, method).length).toBeGreaterThan(reads)
    for (const call of callsOf(tv, 'saveFavorites')) expect(call.args[0]).toEqual(INITIAL)
    view.unmount()
  }

  // No apps on the TV: nothing saved, and the next connection reads them again.
  const tv = createFakeTv({ paired: true, apps: [] })
  mount(tv)
  await waitFor(() => expect(callsOf(tv, 'listApps').length).toBeGreaterThan(0))
  await settle()
  expect(callsOf(tv, 'saveFavorites')).toEqual([])

  const reads = callsOf(tv, 'listApps').length
  setState(tv, 'reconnecting')
  setState(tv, 'connected')
  await waitFor(() => expect(callsOf(tv, 'listApps').length).toBeGreaterThan(reads))
  await settle()
  expect(callsOf(tv, 'saveFavorites')).toEqual([])
})

test('app montata: cerca la tv da non raggiungibile', async () => {
  const user = userEvent.setup()
  const tv = createFakeTv({ paired: true, state: 'unreachable', favorites: [SPOTIFY] })
  const { container } = mount(tv)

  expect(await screen.findByRole('heading', { name: 'Non trovo la TV in rete' })).toBeInTheDocument()

  // Cerca la TV opens the pairing; the phone's back returns to the screen before.
  await user.click(screen.getByRole('button', { name: 'Cerca la TV' }))
  expect(await screen.findByRole('heading', { name: 'Quale TV vuoi comandare?' })).toBeInTheDocument()
  act(() => {
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
  })
  expect(await screen.findByRole('heading', { name: 'Non trovo la TV in rete' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: PAIRING_HEADING })).not.toBeInTheDocument()
  expect(callsOf(tv, 'pairWith')).toEqual([])

  // Again, and this time the pairing succeeds: back to the remote, with the saved favorites.
  await user.click(screen.getByRole('button', { name: 'Cerca la TV' }))
  expect(await screen.findByRole('heading', { name: 'Quale TV vuoi comandare?' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /192\.168\.1\.42/ }))
  await remoteShown()
  expect(callsOf(tv, 'pairWith')).toHaveLength(1)
  await waitFor(() => expect(favoriteNames(container)).toEqual(['Spotify', 'Modifica']))

  // Nothing saved was lost on the way.
  await settle()
  expect(callsOf(tv, 'forget')).toEqual([])
  expect(callsOf(tv, 'saveFavorites')).toEqual([])
  expect(await tv.loadFavorites()).toEqual([SPOTIFY])
})
