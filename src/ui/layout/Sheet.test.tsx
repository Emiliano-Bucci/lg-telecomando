import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, useState, type ComponentType, type ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { Sheet } from './Sheet'

afterEach(() => {
  vi.restoreAllMocks()
})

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

test('foglio: Tab e ritorno del focus', async () => {
  const user = userEvent.setup()
  function Alone({ open }: { open: boolean }) {
    return (
      <>
        <button>Fuori</button>
        {open && (
          <Sheet title="Ingressi" onClose={() => undefined}>
            <button>HDMI 1</button>
            <button>HDMI 2</button>
          </Sheet>
        )}
      </>
    )
  }
  const { rerender } = render(<Alone open={false} />)
  const outside = screen.getByRole('button', { name: 'Fuori' })
  act(() => outside.focus())
  rerender(<Alone open={true} />)

  const dialog = screen.getByRole('dialog', { name: 'Ingressi' })
  expect(dialog).toContainElement(document.activeElement as HTMLElement)

  // Tab from the last control goes back to the first one (X), Shift+Tab from the first to the last.
  const close = screen.getByRole('button', { name: 'Chiudi' })
  const last = screen.getByRole('button', { name: 'HDMI 2' })
  act(() => last.focus())
  await user.tab()
  expect(document.activeElement).toBe(close)
  await user.tab({ shift: true })
  expect(document.activeElement).toBe(last)

  // Without SheetPresence, unmounting gives the focus back to the element of before.
  rerender(<Alone open={false} />)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(document.activeElement).toBe(outside)
})

type PresenceModule = { SheetPresence: ComponentType<{ children?: ReactNode }> }

/** Gives the sheet a real height, as in a browser: with 0 px (plain jsdom) the exit is immediate. */
function giveHeight(px: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(px)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(px)
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(px)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 400,
    bottom: px,
    width: 400,
    height: px,
    toJSON: () => ({}),
  } as DOMRect)
}

test("foglio: focus durante l'uscita", async () => {
  // Loaded at run time, so that the other tests of this file run without it.
  const presencePath = './SheetPresence'
  const { SheetPresence } = (await import(/* @vite-ignore */ presencePath)) as PresenceModule
  giveHeight(600)
  const user = userEvent.setup()
  const onClose = vi.fn()

  function Harness() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button onClick={() => setOpen(true)}>Apri</button>
        <button>Altro</button>
        <SheetPresence>
          {open && (
            <Sheet
              title="Prova"
              onClose={() => {
                onClose()
                setOpen(false)
              }}
            >
              <button>Dentro</button>
            </Sheet>
          )}
        </SheetPresence>
      </>
    )
  }
  render(
    <StrictMode>
      <Harness />
    </StrictMode>,
  )

  const opener = screen.getByRole('button', { name: 'Apri' })
  await user.click(opener)
  const dialog = screen.getByRole('dialog', { name: 'Prova' })
  expect(dialog).toContainElement(document.activeElement as HTMLElement)

  // Fully open first: closed at the bottom edge, the exit would last two frames only.
  await waitFor(() => expect(dialog.style.transform).toBe('translateY(0px)'), { timeout: 3000 })

  // X starts the exit: the sheet is still in the page, hidden from assistive tools,
  // and the focus is back on the element of before.
  await user.click(screen.getByRole('button', { name: 'Chiudi' }))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('dialog', { name: 'Prova' })).not.toBeInTheDocument()
  const exiting = screen.getByRole('dialog', { name: 'Prova', hidden: true })
  expect(exiting).toBe(dialog)
  expect(document.activeElement).toBe(opener)

  // During the exit Esc, X and a touch on the backdrop do nothing.
  await user.keyboard('{Escape}')
  fireEvent.click(screen.getByRole('button', { name: 'Chiudi', hidden: true }))
  fireEvent.click(exiting.parentElement as HTMLElement)
  expect(onClose).toHaveBeenCalledTimes(1)

  // The user moves on; when the node is finally unmounted the focus is left alone.
  const other = screen.getByRole('button', { name: 'Altro' })
  act(() => other.focus())
  await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument(), {
    timeout: 3000,
  })
  expect(document.activeElement).toBe(other)
  expect(onClose).toHaveBeenCalledTimes(1)
})
