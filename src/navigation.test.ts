import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Fragment, createElement, useLayoutEffect } from 'react'
import { expect, test, vi } from 'vitest'
import { App } from './App'
import { initialFavorites } from './favorites/rules'
import { useBackLayer, useNavigation } from './navigation'
import { FAKE_APPS, FAKE_INPUTS, createFakeTv, type FakeTv } from './tv/fake'

/** Seven favorites: every place is taken, so an item sheet offers Modifica preferiti. */
const FULL = initialFavorites(FAKE_APPS, FAKE_INPUTS)

/** Mounts the app, then repeats the TV's state as the real TV does when the app subscribes. */
function mount(tv: FakeTv) {
  const view = render(createElement(App, { tv }))
  act(() => tv.setState(tv.state))
  return view
}

/** The phone's back gesture, as the WebView reports it. */
const back = () =>
  act(() => {
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
  })

const remoteShown = () =>
  waitFor(() => expect(screen.getByRole('button', { name: 'Spegni la TV' })).toBeEnabled())

const tab = (name: 'Telecomando' | 'App' | 'Canali') =>
  within(screen.getByRole('navigation', { name: 'Sezioni' })).getByRole('button', { name })

const pointer = { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true }

test('navigazione: indietro del telefono', async () => {
  const user = userEvent.setup()
  const tv = createFakeTv({ paired: true, favorites: FULL })
  mount(tv)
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

test('indietro: un livello appena apparso prende subito il tasto', () => {
  const close = vi.fn()
  let tabNow = ''
  function Layer() {
    useBackLayer(true, close)
    return null
  }
  /** The phone's back arrives in the same commit that shows the layer. */
  function Shown() {
    useLayoutEffect(() => {
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
    }, [])
    return createElement(Layer)
  }
  function Harness({ open }: { open: boolean }) {
    const { nav, selectTab } = useNavigation()
    tabNow = nav.tab
    return createElement(Fragment, null, createElement('button', { onClick: () => selectTab('apps') }, 'App'), open && createElement(Shown))
  }
  const view = render(createElement(Harness, { open: false }))
  fireEvent.click(screen.getByRole('button', { name: 'App' }))
  view.rerender(createElement(Harness, { open: true }))
  expect(close).toHaveBeenCalledTimes(1)
  expect(tabNow).toBe('apps')
})
