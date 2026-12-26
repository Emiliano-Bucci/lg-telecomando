import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createElement } from 'react'
import { expect, test } from 'vitest'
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

test("indietro: dall'indirizzo IP torna alle TV trovate", async () => {
  const user = userEvent.setup()
  mount(createFakeTv())
  await user.click(await screen.findByRole('button', { name: "Inserisci l'indirizzo IP" }))
  await screen.findByRole('textbox')
  back()
  expect(await screen.findByRole('button', { name: "Inserisci l'indirizzo IP" })).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
})
