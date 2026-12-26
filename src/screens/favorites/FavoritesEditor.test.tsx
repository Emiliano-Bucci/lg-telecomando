import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { Favorite } from '../../tv/contract'
import { FAKE_APPS, createFakeTv } from '../../tv/fake'
import { FavoritesEditor } from './FavoritesEditor'

type FakeTv = ReturnType<typeof createFakeTv>

const app = (title: string): Favorite => {
  const found = FAKE_APPS.find((a) => a.title === title)!
  return { kind: 'app', id: found.id, title: found.title, number: null, icon: found.icon }
}

const HDMI_1: Favorite = { kind: 'input', id: 'HDMI_1', title: 'HDMI 1', number: null, icon: null }

/** The six favorites of the `preferiti-modifica` artboard. */
const six = (): Favorite[] => [...['Netflix', 'Disney+', 'Prime Video', 'DAZN', 'YouTube'].map(app), HDMI_1]

/** The seven favorites of the `preferiti-piene` artboard. */
const seven = (): Favorite[] => [
  ...['Netflix', 'Disney+', 'Prime Video', 'DAZN', 'YouTube', 'RaiPlay'].map(app),
  HDMI_1,
]

const titles = (list: readonly Favorite[]) => list.map((f) => f.title)

/** Lists sent to `saveFavorites`, in order. */
const saved = (tv: FakeTv) =>
  tv.calls.filter((call) => call.method === 'saveFavorites').map((call) => call.args[0] as Favorite[])

/** Order shown on screen, read from the drag handles ("Sposta <titolo>"). */
const shownOrder = () =>
  screen.getAllByRole('button', { name: /^Sposta / }).map((b) => b.getAttribute('aria-label')!.replace(/^Sposta /, ''))

function setup(favorites: Favorite[]) {
  const user = userEvent.setup()
  const tv = createFakeTv({ paired: true, favorites })
  const onChange = vi.fn<(list: Favorite[]) => void>()
  const onClose = vi.fn()
  render(<FavoritesEditor tv={tv} favorites={favorites} onChange={onChange} onClose={onClose} />)
  return { user, tv, onChange, onClose }
}

/** The type switch of Add favorite: tabs or plain buttons, by visible name. */
const typeSwitch = (name: string) =>
  screen.queryByRole('tab', { name }) ?? screen.getByRole('button', { name })

/** The "+" of an item: its own "Aggiungi <titolo>" button, or the whole row named after the item. */
const addButton = (title: string) => {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    screen.queryByRole('button', { name: new RegExp(`^Aggiungi ${escaped}(\\s|$)`) }) ??
    screen.getByRole('button', { name: new RegExp(`^${escaped}(\\s|$)`) })
  )
}

describe('modifica preferiti', () => {
  test('modifica preferiti: toglie', async () => {
    const { user, tv, onChange } = setup(six())

    expect(screen.getByRole('heading', { name: 'Preferiti' })).toBeInTheDocument()
    expect(shownOrder()).toEqual(titles(six()))

    await user.click(screen.getByRole('button', { name: 'Togli Netflix' }))

    // Removed from the screen...
    await waitFor(() => expect(shownOrder()).toEqual(['Disney+', 'Prime Video', 'DAZN', 'YouTube', 'HDMI 1']))
    expect(screen.queryByRole('button', { name: 'Togli Netflix' })).not.toBeInTheDocument()
    // ...and saved on the TV, with the other favorites untouched.
    await waitFor(() => expect(saved(tv)).toHaveLength(1))
    expect(saved(tv)[0]).toEqual(six().slice(1))
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(six().slice(1)))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('modifica preferiti: riordina da tastiera', async () => {
    const { user } = setup(six())

    const handle = screen.getByRole('button', { name: 'Sposta Netflix' })
    handle.focus()
    expect(handle).toHaveFocus()

    await user.keyboard('{ArrowDown}')

    await waitFor(() => expect(shownOrder()).toEqual(['Disney+', 'Netflix', 'Prime Video', 'DAZN', 'YouTube', 'HDMI 1']))
    // The new position is announced to screen readers.
    await waitFor(() => {
      const announced = screen.getAllByRole('status').map((s) => s.textContent ?? '')
      expect(announced.some((text) => text.includes('Netflix') && /\b2 di 6\b/.test(text))).toBe(true)
    })
    // Focus stays on the handle, so the arrows can keep moving it.
    expect(screen.getByRole('button', { name: 'Sposta Netflix' })).toHaveFocus()

    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(shownOrder()).toEqual(['Disney+', 'Prime Video', 'Netflix', 'DAZN', 'YouTube', 'HDMI 1']))
    await waitFor(() => {
      const announced = screen.getAllByRole('status').map((s) => s.textContent ?? '')
      expect(announced.some((text) => text.includes('Netflix') && /\b3 di 6\b/.test(text))).toBe(true)
    })

    await user.keyboard('{ArrowUp}')
    await waitFor(() => expect(shownOrder()).toEqual(['Disney+', 'Netflix', 'Prime Video', 'DAZN', 'YouTube', 'HDMI 1']))
    await waitFor(() => {
      const announced = screen.getAllByRole('status').map((s) => s.textContent ?? '')
      expect(announced.some((text) => text.includes('Netflix') && /\b2 di 6\b/.test(text))).toBe(true)
    })
  })

  test('modifica preferiti: posti finiti', async () => {
    const { user } = setup(seven())

    expect(shownOrder()).toEqual(titles(seven()))
    expect(screen.getByText('7 di 7. Togline uno per aggiungerne un altro.')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Aggiungi/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Fatto' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Togli RaiPlay' }))

    // A free place brings Aggiungi back and removes the "full" text.
    expect(await screen.findByRole('button', { name: 'Aggiungi preferito' })).toBeInTheDocument()
    expect(screen.queryByText('7 di 7. Togline uno per aggiungerne un altro.')).not.toBeInTheDocument()
  })
})

describe('aggiungi preferito', () => {
  test('aggiungi preferito: tre tipi', async () => {
    const { user } = setup(six())

    await user.click(screen.getByRole('button', { name: 'Aggiungi preferito' }))
    expect(await screen.findByRole('heading', { name: 'Aggiungi preferito' })).toBeInTheDocument()

    // App, the first type: the TV apps, without a search.
    expect(await screen.findByText('Mediaset Infinity')).toBeInTheDocument()
    expect(screen.getByText('Galleria')).toBeInTheDocument()
    expect(screen.queryByText('Rai 1')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('Cerca nome o numero')).not.toBeInTheDocument()

    // Canali: the TV channels, with the search.
    await user.click(typeSwitch('Canali'))
    expect(await screen.findByText('Rai 1')).toBeInTheDocument()
    expect(screen.getByText('La7')).toBeInTheDocument()
    expect(screen.queryByText('Mediaset Infinity')).not.toBeInTheDocument()
    const search = screen.getByPlaceholderText('Cerca nome o numero')
    await user.type(search, 'la')
    await waitFor(() => expect(screen.queryByText('Rai 1')).not.toBeInTheDocument())
    expect(screen.queryByText('Canale 5')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /La7/ })).toBeInTheDocument()

    // Ingressi: the TV inputs, with the connected device; no search.
    await user.click(typeSwitch('Ingressi'))
    expect(await screen.findByText('HDMI 2')).toBeInTheDocument()
    expect(screen.getByText('Decoder')).toBeInTheDocument()
    expect(screen.getByText('HDMI 4')).toBeInTheDocument()
    expect(screen.queryByText('La7')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('Cerca nome o numero')).not.toBeInTheDocument()

    // Back to App.
    await user.click(typeSwitch('App'))
    expect(await screen.findByText('Mediaset Infinity')).toBeInTheDocument()
    expect(screen.queryByText('HDMI 2')).not.toBeInTheDocument()
  })

  test('aggiungi preferito: aggiunge e segna', async () => {
    const { user, tv, onChange } = setup(six())

    await user.click(screen.getByRole('button', { name: 'Aggiungi preferito' }))
    await screen.findByText('RaiPlay')

    // Netflix, Disney+, Prime Video, DAZN and YouTube are already there.
    expect(screen.getAllByText('Già tra i preferiti')).toHaveLength(5)

    await user.click(addButton('RaiPlay'))

    await waitFor(() => expect(saved(tv)).toHaveLength(1))
    expect(saved(tv)[0]).toEqual([...six(), app('RaiPlay')])
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith([...six(), app('RaiPlay')]))
    // RaiPlay is now marked as already present.
    await waitFor(() => expect(screen.getAllByText('Già tra i preferiti')).toHaveLength(6))
    const raiplay = screen.getByText('RaiPlay')
    const row = raiplay.closest('button, li, [role="listitem"]') ?? raiplay.parentElement!.parentElement!
    expect(within(row as HTMLElement).getByText('Già tra i preferiti')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('preferiti', () => {
  test('preferiti: salvataggio fallito', async () => {
    const { user, tv, onChange } = setup(six())
    tv.fail('saveFavorites')

    await user.click(screen.getByRole('button', { name: 'Togli Netflix' }))

    // The TV refused the list: the previous one comes back, with a notice.
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await waitFor(() => expect(shownOrder()).toEqual(titles(six())))
    expect(screen.getByRole('button', { name: 'Togli Netflix' })).toBeInTheDocument()
    expect(saved(tv)).toEqual([six().slice(1)])
    if (onChange.mock.calls.length > 0) expect(onChange).toHaveBeenLastCalledWith(six())
  })
})
