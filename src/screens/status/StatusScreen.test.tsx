import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { expect, test, vi } from 'vitest'
import type { AudioState, ConnectionState, TvMethod } from '../../tv/contract'
import { createFakeTv, type FakeTv } from '../../tv/fake'
import { StatusScreen } from './StatusScreen'

const AUDIO: AudioState = { volume: 14, muted: false }

/** Passes the connection state to the screen as the mounted app does: from the TV's notifications. */
function Harness({ tv, onSearch, onOpenTvInfo }: { tv: FakeTv; onSearch: () => void; onOpenTvInfo: () => void }) {
  const [state, setState] = useState<ConnectionState>(tv.state)
  useEffect(() => tv.subscribe(setState, () => undefined), [tv])
  return <StatusScreen tv={tv} tvName="TV salotto" state={state} audio={AUDIO} onOpenTvInfo={onOpenTvInfo} onSearch={onSearch} />
}

/** Renders the screen in a fixed state (`live` follows the TV's notifications instead). */
function setup(state: ConnectionState, live = false) {
  const tv = createFakeTv({ paired: true, state })
  const onSearch = vi.fn()
  const onOpenTvInfo = vi.fn()
  const user = userEvent.setup()
  if (live) {
    render(<Harness tv={tv} onSearch={onSearch} onOpenTvInfo={onOpenTvInfo} />)
  } else {
    render(
      <StatusScreen tv={tv} tvName="TV salotto" state={state} audio={AUDIO} onOpenTvInfo={onOpenTvInfo} onSearch={onSearch} />,
    )
  }
  return { tv, user, onSearch }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })

const callsOf = (tv: FakeTv, method: TvMethod) => tv.calls.filter((c) => c.method === method)

const REMOTE_KEYS = [
  'Su',
  'Giù',
  'Sinistra',
  'Destra',
  'OK',
  'Alza il volume',
  'Abbassa il volume',
  'Indietro',
  'Home',
  'Muto',
  'Canale su',
  'Canale giù',
  'Numeri',
  'Impostazioni della TV',
  'Ingressi',
  'Spegni la TV',
]

test('stati: riconnessione', async () => {
  for (const state of ['reconnecting', 'connecting'] as const) {
    const { tv, user } = setup(state)

    const strip = screen.getByRole('status')
    expect(strip).toHaveTextContent('Mi ricollego alla TV')
    expect(strip).toHaveTextContent('I tasti tornano attivi tra poco.')

    // The strip takes the place of the favorites.
    expect(screen.queryByRole('button', { name: /Modifica/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Aggiungi preferito/ })).not.toBeInTheDocument()

    // The keys stay in place, switched off.
    for (const name of REMOTE_KEYS) expect(button(name)).toBeDisabled()
    expect(screen.getByText('TV salotto')).toBeInTheDocument()

    await user.click(button('OK'))
    await user.click(button('Alza il volume'))
    expect(tv.calls).toEqual([])

    cleanup()
  }
})

test('stati: tv spenta', async () => {
  const { tv, user } = setup('off')

  expect(screen.getByRole('heading', { name: 'La TV sembra spenta' })).toBeInTheDocument()
  expect(screen.getByText('Se è già accesa, mi collego da solo appena risponde.')).toBeInTheDocument()

  await user.click(button('Accendi'))
  await waitFor(() => expect(callsOf(tv, 'powerOn')).toHaveLength(1))

  await user.click(button('Riprova a collegarti'))
  await waitFor(() => expect(callsOf(tv, 'resume')).toHaveLength(1))
  expect(callsOf(tv, 'powerOn')).toHaveLength(1)
})

test('stati: accensione', async () => {
  const { tv, user } = setup('waking', true)

  expect(screen.getByRole('heading', { name: 'Accendo la TV' })).toBeInTheDocument()
  expect(screen.getByText('Può volerci qualche secondo.')).toBeInTheDocument()
  expect(button('Attendi')).toBeDisabled()

  await user.click(button('Annulla'))
  await waitFor(() => expect(callsOf(tv, 'cancelWake')).toHaveLength(1))

  // The wait is over: back to the TV that looks off.
  expect(await screen.findByRole('heading', { name: 'La TV sembra spenta' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Accendo la TV' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Annulla' })).not.toBeInTheDocument()
})

test('stati: non raggiungibile', async () => {
  const { tv, user, onSearch } = setup('unreachable')

  expect(screen.getByRole('heading', { name: 'La TV non risponde' })).toBeInTheDocument()
  expect(screen.getByText('Se la TV ha cambiato indirizzo, cercala di nuovo.')).toBeInTheDocument()

  await user.click(button('Riprova'))
  await waitFor(() => expect(callsOf(tv, 'resume')).toHaveLength(1))
  expect(onSearch).not.toHaveBeenCalled()

  await user.click(button('Cerca la TV'))
  expect(onSearch).toHaveBeenCalledTimes(1)
})
