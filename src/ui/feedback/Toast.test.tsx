import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { Toast } from './Toast'

test('avviso: annuncio e azione', async () => {
  const user = userEvent.setup()
  const onAction = vi.fn()
  render(<Toast message="La TV non ha aperto DAZN." actionLabel="Riprova" onAction={onAction} />)

  // Announced to screen readers as an alert, with its message.
  const alert = screen.getByRole('alert')
  expect(alert).toHaveTextContent('La TV non ha aperto DAZN.')

  // The action is a button inside the alert, called once per touch.
  const action = within(alert).getByRole('button', { name: 'Riprova' })
  expect(onAction).not.toHaveBeenCalled()
  await user.click(action)
  expect(onAction).toHaveBeenCalledTimes(1)
})
