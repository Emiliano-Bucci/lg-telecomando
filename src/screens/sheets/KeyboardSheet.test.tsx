import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { createFakeTv } from '../../tv/fake'
import { KeyboardSheet, difference } from './KeyboardSheet'

function setup(field: string | null = '') {
  const tv = createFakeTv({ paired: true })
  tv.setField(field)
  render(<KeyboardSheet tv={tv} onClose={vi.fn()} />)
  return { tv, user: userEvent.setup(), input: screen.getByRole('textbox', { name: 'Testo per la TV' }) }
}

const button = (name: string) => screen.getByRole('button', { name })

test('scrivi: differenza tra due testi', () => {
  expect(difference('', 'ciao')).toEqual({ remove: 0, add: 'ciao' })
  expect(difference('perche', 'perché ')).toEqual({ remove: 1, add: 'é ' })
  expect(difference('a🙂', 'a')).toEqual({ remove: 1, add: '' })
  expect(difference('uguale', 'uguale')).toEqual({ remove: 0, add: '' })
})

test('scrivi: il testo arriva mentre si scrive', async () => {
  const { tv, user, input } = setup()
  expect(input).toHaveFocus()
  await user.type(input, 'gatto')
  await waitFor(() => expect(tv.field).toBe('gatto'))
  await user.type(input, '{Backspace}i')
  await waitFor(() => expect(tv.field).toBe('gatti'))

  await user.click(button('Cancella'))
  await waitFor(() => expect(tv.field).toBe('gatt'))
  expect(input).toHaveValue('gatt')

  await user.type(input, 'o{Enter}')
  await waitFor(() => expect(tv.calls.some((c) => c.method === 'submitText')).toBe(true))
  expect(tv.field).toBe('gatto')
  await waitFor(() => expect(input).toHaveValue(''))
})

test('scrivi: cancella il testo già presente sulla TV', async () => {
  const { tv, user } = setup('film')
  await user.click(button('Cancella'))
  await waitFor(() => expect(tv.field).toBe('fil'))
})

test('scrivi: senza campo aperto lo dice, poi manda quello che manca', async () => {
  const { tv, user, input } = setup(null)
  expect(await screen.findByText(/non c’è un campo aperto/)).toBeInTheDocument()
  await user.type(input, 'rai')

  tv.setField('')
  await waitFor(() => expect(tv.field).toBe('rai'), { timeout: 3000 })
  expect(screen.getByText('Il testo compare sulla TV mentre scrivi.')).toBeInTheDocument()

  // The field closes: its text does not go into the next one.
  tv.setField(null)
  await waitFor(() => expect(input).toHaveValue(''), { timeout: 3000 })
})

test('scrivi: testo rifiutato', async () => {
  const { tv, user, input } = setup()
  tv.fail('typeText')
  await user.type(input, 'a')
  expect(await screen.findByText('La TV non ha accettato il testo.')).toBeInTheDocument()
  tv.recover('typeText')
  await user.type(input, 'b')
  await waitFor(() => expect(tv.field).toBe('ab'))
})
