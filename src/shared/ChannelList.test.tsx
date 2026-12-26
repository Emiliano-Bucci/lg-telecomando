import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { Channel } from '../tv/contract'
import { ChannelList } from './ChannelList'

const CHANNELS: Channel[] = [
  { id: 'c1', number: '1', name: 'Rai 1' },
  { id: 'c2', number: '2', name: 'Rai 2' },
  { id: 'c5', number: '5', name: 'Canale 5' },
  { id: 'c7', number: '7', name: 'La7' },
  { id: 'c21', number: '21', name: 'Rai 4' },
  { id: 'c22', number: '22', name: 'Iris' },
]

const row = (name: RegExp) => screen.queryByRole('button', { name })

test('canali: ricerca per nome e numero', async () => {
  const user = userEvent.setup()
  const onSelect = vi.fn()
  render(<ChannelList channels={CHANNELS} onSelect={onSelect} trailing={() => null} />)

  // Without a search every channel is listed.
  for (const c of CHANNELS) expect(row(new RegExp(c.name))).toBeInTheDocument()

  const search = screen.getByPlaceholderText('Cerca nome o numero')

  // By name, ignoring case.
  await user.type(search, 'rai')
  expect(row(/Rai 1/)).toBeInTheDocument()
  expect(row(/Rai 2/)).toBeInTheDocument()
  expect(row(/Rai 4/)).toBeInTheDocument()
  expect(row(/Canale 5/)).not.toBeInTheDocument()
  expect(row(/La7/)).not.toBeInTheDocument()
  expect(row(/Iris/)).not.toBeInTheDocument()

  // By number.
  await user.clear(search)
  await user.type(search, '21')
  expect(row(/Rai 4/)).toBeInTheDocument()
  expect(row(/Rai 1/)).not.toBeInTheDocument()
  expect(row(/Rai 2/)).not.toBeInTheDocument()
  expect(row(/Canale 5/)).not.toBeInTheDocument()
  expect(row(/Iris/)).not.toBeInTheDocument()

  // A filtered row still runs the action it was given.
  await user.click(row(/Rai 4/) as HTMLElement)
  expect(onSelect).toHaveBeenCalledWith(CHANNELS[4])
})

test('canali: nessun risultato', async () => {
  const user = userEvent.setup()
  render(<ChannelList channels={CHANNELS} onSelect={vi.fn()} />)

  const search = screen.getByPlaceholderText('Cerca nome o numero')
  await user.type(search, 'rsi')

  // It says nothing was found, naming the search.
  expect(screen.getByText(/Nessun canale per .rsi./)).toBeInTheDocument()
  for (const c of CHANNELS) expect(row(new RegExp(c.name))).not.toBeInTheDocument()

  // It offers to clear the search, which brings the list back.
  await user.click(screen.getByRole('button', { name: 'Cancella la ricerca' }))
  expect(search).toHaveValue('')
  expect(screen.queryByText(/Nessun canale per/)).not.toBeInTheDocument()
  for (const c of CHANNELS) expect(row(new RegExp(c.name))).toBeInTheDocument()
})
