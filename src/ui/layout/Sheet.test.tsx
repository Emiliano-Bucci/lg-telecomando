import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { Sheet } from './Sheet'

test('foglio: focus e chiusura', async () => {
  const user = userEvent.setup()
  const onClose = vi.fn()
  render(
    <>
      <button>Fuori</button>
      <Sheet title="Ingressi" onClose={onClose}>
        <button>HDMI 1</button>
      </Sheet>
    </>,
  )

  // The sheet is a dialog named after its title, and it takes the focus when it opens.
  const dialog = screen.getByRole('dialog', { name: 'Ingressi' })
  expect(dialog).toContainElement(document.activeElement as HTMLElement)

  // A touch inside the sheet does not close it.
  await user.click(screen.getByRole('heading', { name: 'Ingressi' }))
  await user.click(screen.getByRole('button', { name: 'HDMI 1' }))
  expect(onClose).not.toHaveBeenCalled()

  // X closes it.
  await user.click(screen.getByRole('button', { name: 'Chiudi' }))
  expect(onClose).toHaveBeenCalledTimes(1)

  // A touch on the backdrop around the sheet closes it.
  const backdrop = dialog.parentElement as HTMLElement
  expect(backdrop).not.toBe(document.body)
  await user.click(backdrop)
  expect(onClose).toHaveBeenCalledTimes(2)

  // Esc closes it.
  await user.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(3)
})
