import { __raf } from '@react-spring/rafz'
import { Globals } from '@react-spring/web'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from './App'
import { initialFavorites } from './favorites/rules'
import { FAKE_APPS, FAKE_INPUTS, createFakeTv, type FakeTv } from './tv/fake'

function mount(tv: FakeTv) {
  render(createElement(App, { tv }))
  act(() => tv.setState(tv.state))
}

const back = () =>
  act(() => {
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
  })

test('indietro: da Aggiungi preferito torna ai Preferiti', async () => {
  const user = userEvent.setup()
  mount(createFakeTv({ paired: true, favorites: initialFavorites(FAKE_APPS, FAKE_INPUTS).slice(0, 3) }))
  await user.click(await screen.findByRole('button', { name: 'Modifica' }))
  await user.click(await screen.findByRole('button', { name: 'Aggiungi preferito' }))
  await screen.findByRole('heading', { name: 'Aggiungi preferito' })
  back()
  expect(await screen.findByRole('heading', { name: 'Preferiti' })).toBeInTheDocument()
  back()
  expect(await screen.findByRole('button', { name: 'Spegni la TV' })).toBeInTheDocument()
})

test('indietro: chiude il foglio della pressione lunga e resta nella scheda', async () => {
  const user = userEvent.setup()
  mount(createFakeTv({ paired: true, favorites: [] }))
  await user.click(await screen.findByRole('button', { name: 'App' }))
  const pointer = { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true }
  const app = await screen.findByRole('button', { name: /Spotify/ })
  fireEvent.pointerDown(app, pointer)
  await screen.findByRole('dialog', { name: 'Spotify' }, { timeout: 2000 })
  fireEvent.pointerUp(app, pointer)
  back()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.getByRole('heading', { name: 'App' })).toBeInTheDocument()
})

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

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))

/** Waits until the sheet has risen to its open position and the spring loop is idle again. */
async function entered(dialog: HTMLElement) {
  await waitFor(() => expect(dialog.style.transform).toBe('translateY(0px)'), { timeout: 3000 })
  await settle()
}

/** From now on the springs move only on demand: an exit that starts stays where it is. */
function holdMotion() {
  Globals.assign({ frameLoop: 'demand' })
}

afterEach(() => {
  Globals.assign({ frameLoop: 'always' })
  __raf.clear()
  vi.restoreAllMocks()
})

test("indietro: durante l'uscita del foglio", async () => {
  giveHeight(600)
  const user = userEvent.setup()
  mount(createFakeTv({ paired: true, favorites: [] }))
  await user.click(await screen.findByRole('button', { name: 'App' }))
  const pointer = { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true }
  const app = await screen.findByRole('button', { name: /Spotify/ })
  fireEvent.pointerDown(app, pointer)
  const sheet = await screen.findByRole('dialog', { name: 'Spotify' }, { timeout: 2000 })
  fireEvent.pointerUp(app, pointer)
  await entered(sheet)

  // X starts the exit, held still: the sheet is still mounted, going away.
  holdMotion()
  await user.click(within(sheet).getByRole('button', { name: 'Chiudi' }))
  await settle()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(document.querySelector('.velo')).not.toBeNull()

  // One back leaves the App tab: the exiting sheet no longer takes it.
  back()
  expect(await screen.findByRole('button', { name: 'Spegni la TV' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'App' })).not.toBeInTheDocument()
  const tabs = screen.getByRole('navigation', { name: 'Sezioni' })
  expect(within(tabs).getByRole('button', { name: 'Telecomando' })).toHaveAttribute('aria-current', 'page')
  await settle()
  expect(screen.getByRole('button', { name: 'Spegni la TV' })).toBeInTheDocument()
})

const remoteShown = () =>
  waitFor(() => expect(screen.getByRole('button', { name: 'Spegni la TV' })).toBeEnabled())

const tab = (name: 'Telecomando' | 'App' | 'Canali') =>
  within(screen.getByRole('navigation', { name: 'Sezioni' })).getByRole('button', { name })

test('navigazione: indietro del telefono', async () => {
  const user = userEvent.setup()
  const pointer = { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true }
  // Seven favorites: every place is taken, so an item sheet offers Modifica preferiti.
  mount(createFakeTv({ paired: true, favorites: initialFavorites(FAKE_APPS, FAKE_INPUTS) }))
  await remoteShown()

  // A sheet over the remote: back closes only the sheet.
  await user.click(screen.getByRole('button', { name: 'Numeri' }))
  expect(await screen.findByRole('dialog', { name: 'Numeri' })).toBeInTheDocument()
  back()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await remoteShown()
  expect(tab('Telecomando')).toHaveAttribute('aria-current', 'page')

  // A page over the remote: back closes it.
  await user.click(screen.getByRole('button', { name: 'Modifica' }))
  expect(await screen.findByRole('heading', { name: 'Preferiti' })).toBeInTheDocument()
  back()
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Preferiti' })).not.toBeInTheDocument())
  await remoteShown()

  // Another tab: back returns to the remote.
  await user.click(tab('App'))
  expect(await screen.findByRole('heading', { name: 'App' })).toBeInTheDocument()
  back()
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'App' })).not.toBeInTheDocument())
  await remoteShown()
  expect(tab('Telecomando')).toHaveAttribute('aria-current', 'page')

  // Numeri, then Canali in the sheet: back returns to the remote, not to the closed sheet.
  await user.click(screen.getByRole('button', { name: 'Numeri' }))
  const numbers = await screen.findByRole('dialog', { name: 'Numeri' })
  await user.click(within(numbers).getByRole('button', { name: 'Canali' }))
  expect(await screen.findByRole('heading', { name: 'Canali' })).toBeInTheDocument()
  back()
  await remoteShown()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Canali' })).not.toBeInTheDocument()

  // A page opened from a tab: the first back closes the page, the second returns to the remote.
  await user.click(tab('Canali'))
  const row = await screen.findByRole('button', { name: /Canale 5/ })
  fireEvent.pointerDown(row, pointer)
  const sheet = await screen.findByRole('dialog', { name: '5, Canale 5' }, { timeout: 2000 })
  fireEvent.pointerUp(row, pointer)
  await user.click(within(sheet).getByRole('button', { name: /Modifica preferiti/ }))
  expect(await screen.findByRole('heading', { name: 'Preferiti' })).toBeInTheDocument()

  back()
  expect(await screen.findByRole('heading', { name: 'Canali' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Preferiti' })).not.toBeInTheDocument()
  expect(tab('Canali')).toHaveAttribute('aria-current', 'page')

  back()
  await remoteShown()
  expect(screen.queryByRole('heading', { name: 'Canali' })).not.toBeInTheDocument()
  expect(tab('Telecomando')).toHaveAttribute('aria-current', 'page')
})

test("indietro: dall'indirizzo IP torna alle TV trovate", async () => {
  const user = userEvent.setup()
  mount(createFakeTv())
  await user.click(await screen.findByRole('button', { name: "Inserisci l'indirizzo IP" }))
  await screen.findByRole('textbox')
  back()
  expect(await screen.findByRole('button', { name: "Inserisci l'indirizzo IP" })).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
})
