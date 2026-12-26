import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { TvInput } from '../../tv/contract'
import { createFakeTv } from '../../tv/fake'
import { InputsSheet } from './InputsSheet'
import { NumbersSheet } from './NumbersSheet'

// Inputs different from the artboard ones: the sheet must show what the TV reports.
const INPUTS: TvInput[] = [
  { id: 'HDMI_1', label: 'HDMI 1', device: null, active: false },
  { id: 'HDMI_2', label: 'HDMI 2', device: 'Decoder', active: true },
  { id: 'AV_1', label: 'AV', device: 'Videoregistratore', active: false },
]

const keysSent = (tv: ReturnType<typeof createFakeTv>) =>
  tv.calls.filter((call) => call.method === 'key').map((call) => call.args[0])

test('numeri: invia le cifre', async () => {
  const user = userEvent.setup()
  const tv = createFakeTv({ paired: true })
  const onClose = vi.fn()
  const onOpenChannels = vi.fn()
  render(<NumbersSheet tv={tv} onClose={onClose} onOpenChannels={onOpenChannels} />)

  const dialog = screen.getByRole('dialog', { name: 'Numeri' })
  for (const digit of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']) {
    await user.click(within(dialog).getByRole('button', { name: digit }))
  }
  await user.click(within(dialog).getByRole('button', { name: 'OK' }))

  // Every touch sends its key right away, in order.
  await waitFor(() => expect(keysSent(tv)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'ENTER']))

  // The sheet stays open.
  expect(onClose).not.toHaveBeenCalled()
  expect(onOpenChannels).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Numeri' })).toBeInTheDocument()
})

test('numeri: porta ai canali', async () => {
  const user = userEvent.setup()
  const tv = createFakeTv({ paired: true })
  const onClose = vi.fn()
  const onOpenChannels = vi.fn()
  render(<NumbersSheet tv={tv} onClose={onClose} onOpenChannels={onOpenChannels} />)

  await user.click(within(screen.getByRole('dialog', { name: 'Numeri' })).getByRole('button', { name: 'Canali' }))

  // It closes the sheet and opens the Canali tab, without sending anything to the TV.
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onOpenChannels).toHaveBeenCalledTimes(1)
  expect(tv.calls).toEqual([])
})

test('ingressi: elenco con quello in uso', async () => {
  const tv = createFakeTv({ paired: true, inputs: INPUTS })
  render(<InputsSheet tv={tv} onClose={vi.fn()} />)

  const dialog = screen.getByRole('dialog', { name: 'Ingressi' })
  const hdmi1 = await within(dialog).findByRole('button', { name: /HDMI 1/ })
  const hdmi2 = within(dialog).getByRole('button', { name: /HDMI 2/ })
  const av = within(dialog).getByRole('button', { name: /^AV/ })
  expect(tv.calls.some((call) => call.method === 'listInputs')).toBe(true)

  // One row per input read from the TV, in the TV order.
  const rows = within(dialog)
    .getAllByRole('button')
    .filter((button) => button.getAttribute('aria-label') !== 'Chiudi')
  expect(rows).toEqual([hdmi1, hdmi2, av])

  // Label and connected device, as in the artboard.
  expect(hdmi1).toHaveTextContent('Nessun dispositivo')
  expect(hdmi2).toHaveTextContent('Decoder')
  expect(av).toHaveTextContent('Videoregistratore')

  // Only the input in use says so.
  expect(within(hdmi2).getByText('In uso')).toBeInTheDocument()
  expect(hdmi1).not.toHaveTextContent('In uso')
  expect(av).not.toHaveTextContent('In uso')
})

test('ingressi: cambia ingresso', async () => {
  const user = userEvent.setup()
  const tv = createFakeTv({ paired: true, inputs: INPUTS })
  const onClose = vi.fn()
  render(<InputsSheet tv={tv} onClose={onClose} />)

  await user.click(await screen.findByRole('button', { name: /^AV/ }))

  // It switches to the id read from the TV, then closes the sheet.
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  expect(tv.calls.filter((call) => call.method === 'switchInput')).toEqual([
    { method: 'switchInput', args: ['AV_1'] },
  ])
})

test('ingressi: errore con riprova', async () => {
  const user = userEvent.setup()

  // Reading fails: a notice with Riprova, which reads them again.
  const tv = createFakeTv({ paired: true, inputs: INPUTS })
  tv.fail('listInputs')
  const onClose = vi.fn()
  const { unmount } = render(<InputsSheet tv={tv} onClose={onClose} />)

  const readAlert = await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: /HDMI 2/ })).not.toBeInTheDocument()
  tv.recover('listInputs')
  await user.click(within(readAlert).getByRole('button', { name: 'Riprova' }))
  expect(await screen.findByRole('button', { name: /HDMI 2/ })).toBeInTheDocument()
  expect(tv.calls.filter((call) => call.method === 'listInputs')).toHaveLength(2)
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(onClose).not.toHaveBeenCalled()
  unmount()

  // Switching fails: a notice with Riprova, the sheet stays open; Riprova switches again.
  const other = createFakeTv({ paired: true, inputs: INPUTS })
  other.fail('switchInput')
  const onCloseOther = vi.fn()
  render(<InputsSheet tv={other} onClose={onCloseOther} />)

  await user.click(await screen.findByRole('button', { name: /HDMI 1/ }))
  const switchAlert = await screen.findByRole('alert')
  expect(onCloseOther).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Ingressi' })).toBeInTheDocument()

  other.recover('switchInput')
  await user.click(within(switchAlert).getByRole('button', { name: 'Riprova' }))
  await waitFor(() => expect(onCloseOther).toHaveBeenCalledTimes(1))
  expect(other.calls.filter((call) => call.method === 'switchInput')).toEqual([
    { method: 'switchInput', args: ['HDMI_1'] },
    { method: 'switchInput', args: ['HDMI_1'] },
  ])
})
