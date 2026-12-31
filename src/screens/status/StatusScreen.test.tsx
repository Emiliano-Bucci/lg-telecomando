import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type { ConnectionState, TvMethod } from '../../tv/contract'
import { createFakeTv, type FakeTv } from '../../tv/fake'
import { StatusScreen } from './StatusScreen'

/** Passes the connection state to the screen as the mounted app does: from the TV's notifications. */
function Harness({ tv, onSearch, onOpenTvInfo }: { tv: FakeTv; onSearch: () => void; onOpenTvInfo: () => void }) {
  const [state, setState] = useState<ConnectionState>(tv.state)
  useEffect(() => tv.subscribe(setState, () => undefined), [tv])
  return <StatusScreen tv={tv} tvName="TV salotto" state={state} onOpenTvInfo={onOpenTvInfo} onSearch={onSearch} />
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
      <StatusScreen tv={tv} tvName="TV salotto" state={state} onOpenTvInfo={onOpenTvInfo} onSearch={onSearch} />,
    )
  }
  return { tv, user, onSearch }
}

afterEach(() => vi.useRealTimers())

const button = (name: string | RegExp) => screen.getByRole('button', { name })

const callsOf = (tv: FakeTv, method: TvMethod) => tv.calls.filter((c) => c.method === method)

test('stati: collegamento', async () => {
  const { tv, user } = setup('connecting')
  expect(screen.getByRole('status')).toHaveTextContent('Mi collego alla TV')
  expect(button('Accendi')).toBeDisabled()

  // No need to wait for the TV to be given up: it can be switched on now.
  await user.click(button('Accendi la TV'))
  await waitFor(() => expect(callsOf(tv, 'powerOn')).toHaveLength(1))
})

test('stati: accensione senza indirizzo della TV', async () => {
  const { tv, user } = setup('unreachable')
  tv.fail('powerOn', { code: 'wake_unknown', message: 'x' })
  await user.click(button('Accendi'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Accendila questa volta con il telecomando LG')

  tv.fail('powerOn', { code: 'wake_failed', message: 'x' })
  await user.click(button('Accendi'))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('La TV non si è accesa.'))
})

test('stati: tv spenta', async () => {
  const { tv, user } = setup('off')

  expect(screen.getByRole('heading', { name: 'La TV sembra spenta' })).toBeInTheDocument()
  expect(screen.getByText(/mi collego da solo/)).toBeInTheDocument()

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
  expect(button('Accendi')).toBeDisabled()

  await user.click(button('Annulla'))
  await waitFor(() => expect(callsOf(tv, 'cancelWake')).toHaveLength(1))

  // The wait is over: back to the TV that looks off.
  expect(await screen.findByRole('heading', { name: 'La TV sembra spenta' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Accendo la TV' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Annulla' })).not.toBeInTheDocument()
})

test('stati: non raggiungibile', async () => {
  const { tv, user, onSearch } = setup('unreachable')

  expect(screen.getByRole('heading', { name: 'Non trovo la TV in rete' })).toBeInTheDocument()
  expect(screen.getByText(/controlla il wifi di TV e telefono o staccale la corrente/)).toBeInTheDocument()

  await user.click(button('Riprova'))
  await waitFor(() => expect(callsOf(tv, 'resume')).toHaveLength(1))
  expect(onSearch).not.toHaveBeenCalled()

  await user.click(button('Cerca la TV'))
  expect(onSearch).toHaveBeenCalledTimes(1)
})

test('stati: cerca la tv in ogni stato non collegato', async () => {
  for (const state of ['connecting', 'off', 'waking', 'unreachable'] as const) {
    const tv = createFakeTv({ paired: true, state })
    const onSearch = vi.fn()
    const { unmount } = render(
      <StatusScreen tv={tv} tvName="TV salotto" state={state} onOpenTvInfo={vi.fn()} onSearch={onSearch} />,
    )
    await userEvent.click(button('Cerca la TV'))
    expect(onSearch, state).toHaveBeenCalledTimes(1)
    unmount()
  }
})

test('stati: accensione lenta', () => {
  vi.useFakeTimers()
  const tv = createFakeTv({ paired: true, state: 'waking' })
  const view = (state: ConnectionState) => (
    <StatusScreen tv={tv} tvName="TV salotto" state={state} onOpenTvInfo={vi.fn()} onSearch={vi.fn()} />
  )
  const { rerender } = render(view('waking'))
  act(() => void vi.advanceTimersByTime(9_900))
  expect(screen.getByText('Può volerci qualche secondo.')).toBeInTheDocument()

  act(() => void vi.advanceTimersByTime(200))
  expect(screen.getByRole('heading', { name: 'Accendo la TV' })).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent(/usa il telecomando LG.*staccale la corrente per 30 secondi/)
  // Still trying: nothing was cancelled.
  expect(callsOf(tv, 'cancelWake')).toEqual([])

  // The next time it starts from the beginning.
  rerender(view('unreachable'))
  rerender(view('waking'))
  expect(screen.getByText('Può volerci qualche secondo.')).toBeInTheDocument()
})

test('stati: accensione fallita con la tv in standby', async () => {
  const { tv, user } = setup('waking', true)
  act(() => tv.setState('off'))
  expect(await screen.findByRole('alert')).toHaveTextContent('La TV non si è accesa.')

  // Cancelled by the user: nothing to say.
  act(() => tv.setState('connecting'))
  act(() => tv.setState('waking'))
  await user.click(button('Annulla'))
  expect(await screen.findByRole('heading', { name: 'La TV sembra spenta' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
