import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { expect, test, vi } from 'vitest'
import type { ConnectionState, TvError, TvInfo } from '../../tv/contract'
import { createFakeTv, type FakeTv, type FakeTvOptions } from '../../tv/fake'
import { PairingScreen } from './PairingScreen'

/** Passes the connection state to the screen as the mounted app does: from the TV's notifications. */
function Harness({ tv }: { tv: FakeTv }) {
  const [state, setState] = useState<ConnectionState>(tv.state)
  useEffect(() => tv.subscribe(setState, () => undefined), [tv])
  return <PairingScreen tv={tv} state={state} />
}

function setup(options: FakeTvOptions = {}) {
  const tv = createFakeTv(options)
  const user = userEvent.setup()
  render(<Harness tv={tv} />)
  return { tv, user }
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Makes `pairWith` wait until the test settles it, as the real TV does while asking for confirmation. */
function holdPairing(tv: FakeTv) {
  const pending: Deferred<TvInfo>[] = []
  const pairWith = vi.fn((address: string, name?: string) => {
    void address
    void name
    const next = deferred<TvInfo>()
    pending.push(next)
    return next.promise
  })
  tv.pairWith = pairWith
  return { pairWith, last: () => pending[pending.length - 1] }
}

const REFUSED: TvError = { code: 'refused', message: 'La TV ha rifiutato la richiesta.' }
const CANCELLED: TvError = { code: 'cancelled', message: 'Abbinamento annullato.' }
const UNREACHABLE: TvError = { code: 'unreachable', message: 'La TV non risponde.' }

const discoverCalls = (tv: FakeTv) => tv.calls.filter((c) => c.method === 'discover').length
const pairCalls = (tv: FakeTv) => tv.calls.filter((c) => c.method === 'pairWith')

async function openManualAddress(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: "Inserisci l'indirizzo IP" }))
  expect(await screen.findByRole('heading', { name: 'Indirizzo della TV' })).toBeInTheDocument()
  return screen.getByRole('textbox')
}

test('abbinamento: mostra le tv trovate', async () => {
  const tv = createFakeTv()
  const search = deferred<TvInfo[]>()
  const discover = tv.discover
  tv.discover = vi.fn(() => discover().then((found) => search.promise.then(() => found)))
  render(<Harness tv={tv} />)

  // The search starts by itself and shows the `ricerca` artboard while it runs.
  expect(await screen.findByRole('heading', { name: 'Cerco la TV sul wifi' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: "Inserisci l'indirizzo IP" })).toBeInTheDocument()
  expect(tv.discover).toHaveBeenCalledTimes(1)

  await act(async () => search.resolve([]))

  expect(await screen.findByRole('heading', { name: 'Quale TV vuoi comandare?' })).toBeInTheDocument()
  const salotto = screen.getByRole('button', { name: /TV salotto/ })
  expect(salotto).toHaveTextContent('192.168.1.42')
  const camera = screen.getByRole('button', { name: /LG camera/ })
  expect(camera).toHaveTextContent('192.168.1.57')
  expect(screen.getByRole('button', { name: 'Cerca di nuovo' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: "Inserisci l'indirizzo IP" })).toBeInTheDocument()
})

test('abbinamento: nessuna tv', async () => {
  const { tv, user } = setup({ found: [] })

  expect(await screen.findByRole('heading', { name: 'Nessuna TV trovata' })).toBeInTheDocument()
  expect(screen.getByText('La TV è accesa?')).toBeInTheDocument()
  expect(discoverCalls(tv)).toBe(1)

  await user.click(screen.getByRole('button', { name: 'Cerca di nuovo' }))
  await waitFor(() => expect(discoverCalls(tv)).toBe(2))
  expect(await screen.findByRole('heading', { name: 'Nessuna TV trovata' })).toBeInTheDocument()

  const field = await openManualAddress(user)
  expect(field).toHaveAttribute('inputmode', 'decimal')
  expect(screen.getByRole('button', { name: 'Collega' })).toBeInTheDocument()
  expect(pairCalls(tv)).toHaveLength(0)
})

test('abbinamento: indirizzo non valido', async () => {
  const { tv, user } = setup({ found: [] })
  const field = await openManualAddress(user)

  await user.type(field, '192.168.1.420')
  await user.click(screen.getByRole('button', { name: 'Collega' }))

  const message = 'Indirizzo non valido: ogni numero va da 0 a 255.'
  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(field).toHaveAttribute('aria-invalid', 'true')
  expect(field).toHaveAccessibleDescription(expect.stringContaining(message))
  expect(field).toHaveValue('192.168.1.420')

  // An incomplete address is not valid either.
  await user.clear(field)
  await user.type(field, '192.168.1')
  await user.click(screen.getByRole('button', { name: 'Collega' }))
  expect(field).toHaveAttribute('aria-invalid', 'true')

  expect(pairCalls(tv)).toHaveLength(0)
  expect(screen.getByRole('heading', { name: 'Indirizzo della TV' })).toBeInTheDocument()
})

test('abbinamento: attesa e annulla', async () => {
  const tv = createFakeTv()
  const { pairWith, last } = holdPairing(tv)
  const cancel = tv.cancelPairing
  tv.cancelPairing = vi.fn(async () => {
    await cancel()
    last()?.reject({ ...CANCELLED })
  })
  const user = userEvent.setup()
  render(<Harness tv={tv} />)

  await user.click(await screen.findByRole('button', { name: /TV salotto/ }))
  expect(pairWith).toHaveBeenCalledTimes(1)
  expect(pairWith.mock.calls[0][0]).toBe('192.168.1.42')
  expect(pairWith.mock.calls[0][1]).toBe('TV salotto')

  act(() => tv.setState('awaiting_confirmation'))

  expect(await screen.findByRole('heading', { name: 'Accetta la richiesta sulla TV' })).toBeInTheDocument()
  expect(screen.getByText('Aspetto la conferma')).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Annulla' }))

  expect(tv.cancelPairing).toHaveBeenCalledTimes(1)
  await waitFor(() =>
    expect(screen.queryByRole('heading', { name: 'Accetta la richiesta sulla TV' })).not.toBeInTheDocument(),
  )
  // Cancelling is not a refusal.
  expect(screen.queryByRole('heading', { name: 'La TV non ha accettato' })).not.toBeInTheDocument()
  expect(pairWith).toHaveBeenCalledTimes(1)
})

test('abbinamento: rifiutato', async () => {
  const tv = createFakeTv()
  const { pairWith, last } = holdPairing(tv)
  const user = userEvent.setup()
  render(<Harness tv={tv} />)

  const refuse = async () => {
    act(() => tv.setState('awaiting_confirmation'))
    await screen.findByRole('heading', { name: 'Accetta la richiesta sulla TV' })
    await act(async () => {
      tv.setState('refused')
      last().reject({ ...REFUSED })
    })
    expect(await screen.findByRole('heading', { name: 'La TV non ha accettato' })).toBeInTheDocument()
  }

  await user.click(await screen.findByRole('button', { name: /TV salotto/ }))
  await refuse()
  expect(screen.getByRole('button', { name: "Scegli un'altra TV" })).toBeInTheDocument()

  // Invia di nuovo asks the same TV again.
  await user.click(screen.getByRole('button', { name: 'Invia di nuovo' }))
  await waitFor(() => expect(pairWith).toHaveBeenCalledTimes(2))
  expect(pairWith.mock.calls[1][0]).toBe('192.168.1.42')

  await refuse()
  const searches = discoverCalls(tv)

  // Scegli un'altra TV goes back to the list of TVs found.
  await user.click(screen.getByRole('button', { name: "Scegli un'altra TV" }))
  expect(await screen.findByRole('heading', { name: 'Quale TV vuoi comandare?' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /LG camera/ })).toBeInTheDocument()
  expect(discoverCalls(tv)).toBeGreaterThan(searches)
  expect(pairWith).toHaveBeenCalledTimes(2)
})

test('abbinamento: indirizzo che non risponde', async () => {
  const { tv, user } = setup({ found: [] })
  tv.fail('pairWith', UNREACHABLE)
  const field = await openManualAddress(user)

  await user.type(field, '192.168.1.50')
  await user.click(screen.getByRole('button', { name: 'Collega' }))

  await waitFor(() => expect(pairCalls(tv)).toHaveLength(1))
  expect(pairCalls(tv)[0].args[0]).toBe('192.168.1.50')

  // Same screen, the address stays, the error is under the field as in `ip-errore`.
  await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'))
  expect(field).toHaveAccessibleDescription(expect.stringMatching(/non risponde/i))
  expect(screen.getByRole('heading', { name: 'Indirizzo della TV' })).toBeInTheDocument()
  expect(screen.getByRole('textbox')).toHaveValue('192.168.1.50')
  expect(screen.queryByText('Indirizzo non valido: ogni numero va da 0 a 255.')).not.toBeInTheDocument()
})
