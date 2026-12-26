import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { ConnectionState, TvInfo, TvMethod } from '../../tv/contract'
import { FAKE_TV, createFakeTv, type FakeTv } from '../../tv/fake'
import { TvInfoScreen } from './TvInfoScreen'

type Overrides = {
  info?: TvInfo
  state?: ConnectionState
}

function setup(overrides: Overrides = {}) {
  const user = userEvent.setup()
  const tv = createFakeTv({ paired: true, tv: overrides.info ?? FAKE_TV, state: overrides.state })
  const onBack = vi.fn()
  const onForgotten = vi.fn()
  render(<TvInfoScreen tv={tv} state={overrides.state ?? 'connected'} onBack={onBack} onForgotten={onForgotten} />)
  return { user, tv, onBack, onForgotten }
}

const callsOf = (tv: FakeTv, method: TvMethod) => tv.calls.filter((c) => c.method === method)

/**
 * The value shown next to a label ("Stato", "Modello"…): the text of the
 * smallest element that holds the label and something more, minus the label.
 * Works with a definition list or with any other row layout.
 */
function valueOf(label: string): string {
  const term = screen.getByText(label, { exact: true })
  let row: HTMLElement | null = term.parentElement
  while (row && (row.textContent ?? '').trim() === label) row = row.parentElement
  if (!row) throw new Error(`Nessun valore accanto a "${label}"`)
  return (row.textContent ?? '').replace(label, '').trim()
}

/** Waits until the page shows the data read from the TV. */
const loaded = (name: string) => screen.findByRole('heading', { name })

describe('la tua tv', () => {
  test('la tua tv: dati', async () => {
    setup()

    expect(screen.getByRole('heading', { name: 'La tua TV' })).toBeInTheDocument()
    await loaded('TV salotto')

    expect(valueOf('Stato')).toBe('Connessa')
    expect(valueOf('Indirizzo')).toBe('192.168.1.42')
    expect(valueOf('Modello')).toBe('OLED55C24LA')
    // FAKE_TV has already been switched on from the phone.
    expect(valueOf('Accensione dal telefono')).toBe('Funziona')
    expect(screen.getByRole('button', { name: 'Dimentica questa TV' })).toBeInTheDocument()
  })

  test('la tua tv: dati, accensione da provare', async () => {
    setup({ info: { ...FAKE_TV, wakeProven: false }, state: 'off' })

    await loaded('TV salotto')
    expect(valueOf('Stato')).toBe('Spenta')
    expect(valueOf('Accensione dal telefono')).toBe('Da provare')
  })

  test('la tua tv: dato mancante', async () => {
    setup({ info: { ...FAKE_TV, model: null, mac: null, wakeProven: false } })

    await loaded('TV salotto')
    expect(valueOf('Modello')).toBe('Non disponibile')
    // The other data are still there.
    expect(valueOf('Indirizzo')).toBe('192.168.1.42')
    expect(valueOf('Stato')).toBe('Connessa')
  })

  test('la tua tv: dato mancante, indirizzo vuoto', async () => {
    setup({ info: { ...FAKE_TV, address: '', model: null } })

    await loaded('TV salotto')
    expect(valueOf('Indirizzo')).toBe('Non disponibile')
    expect(valueOf('Modello')).toBe('Non disponibile')
  })

  test('la tua tv: dimentica', async () => {
    const { user, tv, onForgotten } = setup()
    await loaded('TV salotto')

    await user.click(screen.getByRole('button', { name: 'Dimentica questa TV' }))

    // Asks first, without forgetting anything yet.
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'Dimenticare TV salotto?' })).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Per usarla di nuovo dovrai accettare la richiesta sulla TV. I preferiti vengono cancellati.',
      ),
    ).toBeInTheDocument()
    expect(callsOf(tv, 'forget')).toHaveLength(0)
    expect(onForgotten).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Dimentica TV' }))

    // The TV is forgotten and the app goes back to pairing.
    await waitFor(() => expect(callsOf(tv, 'forget')).toHaveLength(1))
    await waitFor(() => expect(onForgotten).toHaveBeenCalledTimes(1))
    expect(tv.state).toBe('unpaired')
    expect(await tv.info()).toBeNull()
  })

  test('la tua tv: annulla', async () => {
    const { user, tv, onForgotten, onBack } = setup()
    await loaded('TV salotto')

    await user.click(screen.getByRole('button', { name: 'Dimentica questa TV' }))
    const dialog = await screen.findByRole('dialog')

    await user.click(within(dialog).getByRole('button', { name: 'Annulla' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // Nothing changed: the TV is still paired and the page still shows it.
    expect(callsOf(tv, 'forget')).toHaveLength(0)
    expect(onForgotten).not.toHaveBeenCalled()
    expect(onBack).not.toHaveBeenCalled()
    expect(tv.state).toBe('connected')
    expect(await tv.info()).toEqual(FAKE_TV)
    expect(screen.getByRole('heading', { name: 'TV salotto' })).toBeInTheDocument()
    expect(valueOf('Modello')).toBe('OLED55C24LA')
    expect(screen.getByRole('button', { name: 'Dimentica questa TV' })).toBeInTheDocument()
  })
})
