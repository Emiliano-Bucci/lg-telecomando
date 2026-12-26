import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { Channel, Favorite } from '../../tv/contract'
import { createFakeTv } from '../../tv/fake'
import { ChannelsScreen } from './ChannelsScreen'

// Channels different from the artboard ones: the screen must show and open what the TV reports.
const CHANNELS: Channel[] = [
  { id: 'ch-rai1', number: '1', name: 'Rai 1' },
  { id: 'ch-canale5', number: '5', name: 'Canale 5' },
  { id: 'ch-sky-tg24', number: '50', name: 'Sky TG24' },
]

function setup(options: { channels?: Channel[]; favorites?: Favorite[] } = {}) {
  const tv = createFakeTv({ paired: true, channels: options.channels ?? CHANNELS })
  const handlers = {
    onAddFavorite: vi.fn(),
    onRemoveFavorite: vi.fn(),
    onEditFavorites: vi.fn(),
  }
  const view = render(<ChannelsScreen tv={tv} favorites={options.favorites ?? []} {...handlers} />)
  return { tv, handlers, view }
}

const opened = (tv: ReturnType<typeof createFakeTv>) => tv.calls.filter((call) => call.method === 'openChannel')

test('canali: apertura', async () => {
  const user = userEvent.setup()
  const { tv } = setup()

  await user.click(await screen.findByRole('button', { name: /Canale 5/ }))

  // It opens the touched channel with the id read from the TV, and nothing else.
  await waitFor(() => expect(opened(tv)).toEqual([{ method: 'openChannel', args: ['ch-canale5'] }]))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('canali: elenco vuoto', async () => {
  const user = userEvent.setup()
  const tv = createFakeTv({ paired: true, channels: CHANNELS })
  // The first reading finds no channels; the next one finds those of the TV.
  const list = vi.spyOn(tv, 'listChannels').mockResolvedValueOnce([])
  render(
    <ChannelsScreen
      tv={tv}
      favorites={[]}
      onAddFavorite={vi.fn()}
      onRemoveFavorite={vi.fn()}
      onEditFavorites={vi.fn()}
    />,
  )

  // Empty state as in the artboard, with Leggi di nuovo and no search.
  expect(await screen.findByRole('heading', { name: 'Nessun canale sulla TV' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Rai 1/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()

  // Leggi di nuovo reads the channels again and shows them.
  await user.click(screen.getByRole('button', { name: 'Leggi di nuovo' }))
  expect(await screen.findByRole('button', { name: /Rai 1/ })).toBeInTheDocument()
  expect(list).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('heading', { name: 'Nessun canale sulla TV' })).not.toBeInTheDocument()
})

test('canali: caricamento', async () => {
  const tv = createFakeTv({ paired: true, channels: CHANNELS })
  let answer: (channels: Channel[]) => void = () => undefined
  vi.spyOn(tv, 'listChannels').mockImplementationOnce(
    () =>
      new Promise<Channel[]>((resolve) => {
        answer = resolve
      }),
  )
  render(
    <ChannelsScreen
      tv={tv}
      favorites={[]}
      onAddFavorite={vi.fn()}
      onRemoveFavorite={vi.fn()}
      onEditFavorites={vi.fn()}
    />,
  )

  // While the TV has not answered: the placeholder, no rows, no empty state.
  expect(await screen.findByText(/Leggo i canali dalla TV/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Rai 1/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Nessun canale sulla TV' })).not.toBeInTheDocument()

  // Once the TV answers, the list replaces the placeholder.
  answer(CHANNELS)
  expect(await screen.findByRole('button', { name: /Rai 1/ })).toBeInTheDocument()
  expect(screen.queryByText(/Leggo i canali dalla TV/)).not.toBeInTheDocument()
})

test('canali: preferito dalla pressione lunga', async () => {
  const user = userEvent.setup()
  const { tv, handlers } = setup()

  const row = await screen.findByRole('button', { name: /Canale 5/ })
  fireEvent.pointerDown(row, { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true })

  // Holding the row opens the item sheet of that channel, titled with its number.
  const sheet = await screen.findByRole('dialog', { name: '5, Canale 5' }, { timeout: 2000 })
  fireEvent.pointerUp(row, { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true })
  expect(within(sheet).getByRole('button', { name: /Apri sulla TV/ })).toBeInTheDocument()
  // The long press alone does not open the channel.
  expect(opened(tv)).toEqual([])

  await user.click(within(sheet).getByRole('button', { name: /Aggiungi ai preferiti/ }))
  expect(handlers.onAddFavorite).toHaveBeenCalledWith({
    kind: 'channel',
    id: 'ch-canale5',
    title: 'Canale 5',
    number: '5',
    icon: null,
  })
})

test('canali: errore con riprova', async () => {
  const user = userEvent.setup()
  const { tv } = setup()
  tv.fail('openChannel')

  await user.click(await screen.findByRole('button', { name: /Canale 5/ }))

  // The channel does not open: a notice with Riprova.
  const alert = await screen.findByRole('alert')
  const retry = within(alert).getByRole('button', { name: 'Riprova' })

  // Riprova opens the same channel again; once it works the notice goes away.
  tv.recover('openChannel')
  await user.click(retry)
  await waitFor(() =>
    expect(opened(tv)).toEqual([
      { method: 'openChannel', args: ['ch-canale5'] },
      { method: 'openChannel', args: ['ch-canale5'] },
    ]),
  )
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
})
