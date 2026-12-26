import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { Favorite } from '../tv/contract'
import { ItemSheet } from './ItemSheet'

const NOW: Favorite = { kind: 'app', id: 'now', title: 'NOW', number: null, icon: null }
const CANALE5: Favorite = { kind: 'channel', id: 'c5', title: 'Canale 5', number: '5', icon: null }

const app = (id: string): Favorite => ({ kind: 'app', id, title: id, number: null, icon: null })
const SEVEN: Favorite[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(app)

function handlers() {
  return {
    onAdd: vi.fn(),
    onRemove: vi.fn(),
    onEditFavorites: vi.fn(),
    onOpen: vi.fn(() => Promise.resolve()),
    onClose: vi.fn(),
  }
}

test('foglio elemento: aggiunge o toglie', async () => {
  const user = userEvent.setup()

  // Not among the favorites: it offers to add it.
  const first = handlers()
  const { unmount } = render(<ItemSheet item={NOW} favorites={[app('x')]} {...first} />)
  expect(screen.getByRole('dialog', { name: 'NOW' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Togli dai preferiti/ })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /Aggiungi ai preferiti/ }))
  expect(first.onAdd).toHaveBeenCalledWith(NOW)
  expect(first.onRemove).not.toHaveBeenCalled()
  unmount()

  // Already a favorite: it offers to remove it.
  const second = handlers()
  render(<ItemSheet item={NOW} favorites={[app('x'), NOW]} {...second} />)
  expect(screen.queryByRole('button', { name: /Aggiungi ai preferiti/ })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /Togli dai preferiti/ }))
  expect(second.onRemove).toHaveBeenCalledWith(NOW)
  expect(second.onAdd).not.toHaveBeenCalled()
})

test('foglio elemento: preferiti pieni', async () => {
  const user = userEvent.setup()

  // Seven favorites and the channel is not among them: Edit favorites instead of Add.
  const full = handlers()
  const { unmount } = render(<ItemSheet item={CANALE5} favorites={SEVEN} {...full} />)
  expect(screen.getByRole('dialog', { name: '5, Canale 5' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Aggiungi ai preferiti/ })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /Modifica preferiti/ }))
  expect(full.onEditFavorites).toHaveBeenCalledTimes(1)
  expect(full.onAdd).not.toHaveBeenCalled()
  unmount()

  // Seven favorites with this one among them: it can still be removed.
  const already = handlers()
  const withIt = [...SEVEN.slice(0, 6), CANALE5]
  render(<ItemSheet item={CANALE5} favorites={withIt} {...already} />)
  expect(screen.queryByRole('button', { name: /Modifica preferiti/ })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Togli dai preferiti/ })).toBeInTheDocument()
})

test('foglio elemento: apre sulla tv', async () => {
  const user = userEvent.setup()
  const h = handlers()
  render(<ItemSheet item={CANALE5} favorites={[]} {...h} />)

  await user.click(screen.getByRole('button', { name: /Apri sulla TV/ }))
  expect(h.onOpen).toHaveBeenCalledWith(CANALE5)
  await waitFor(() => expect(h.onClose).toHaveBeenCalledTimes(1))
})
