import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, useState, type ComponentType, type ReactNode } from 'react'
import { beforeEach, expect, test } from 'vitest'

type Position = { current: number | null }
type PresenceModule = {
  SheetPresence: ComponentType<{ children?: ReactNode }>
  useSheetPresence: () => { present: boolean; onExited: () => void; position: Position }
}
const seen: { position: Position | null } = { position: null }
let presence: PresenceModule

// Loaded at run time, so that a run of other files together with this one does not break on import.
beforeEach(async () => {
  const modulePath = './SheetPresence'
  presence = (await import(/* @vite-ignore */ modulePath)) as PresenceModule
})

/** Shows what the presence hook gives, and keeps an internal counter to see fresh instances. */
function Probe() {
  const { present, onExited, position } = presence.useSheetPresence()
  const [count, setCount] = useState(0)
  seen.position = position
  return (
    <div data-testid="sonda">
      <span>{present ? 'presente' : 'in uscita'}</span>
      <button type="button" onClick={() => setCount((n) => n + 1)}>
        Contatore: {count}
      </button>
      <button type="button" onClick={onExited}>
        Uscita finita
      </button>
    </div>
  )
}

function Harness({ open }: { open: boolean }) {
  const { SheetPresence } = presence
  return (
    <StrictMode>
      <SheetPresence>{open && <Probe />}</SheetPresence>
    </StrictMode>
  )
}

test('presenza: smonta solo a uscita finita', async () => {
  const user = userEvent.setup()
  const { rerender } = render(<Harness open={true} />)

  // Open: the child sees present = true and keeps its own state.
  const node = screen.getByTestId('sonda')
  expect(screen.getByText('presente')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Contatore: 0' }))
  expect(screen.getByRole('button', { name: 'Contatore: 1' })).toBeInTheDocument()

  // The child becomes false: the same node stays, with present = false.
  rerender(<Harness open={false} />)
  expect(screen.getByTestId('sonda')).toBe(node)
  expect(screen.getByText('in uscita')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Contatore: 1' })).toBeInTheDocument()

  // It stays mounted across renders until onExited is called.
  rerender(<Harness open={false} />)
  expect(screen.getByTestId('sonda')).toBe(node)

  // The exiting sheet writes its visible height; when the exit is over it is reset.
  expect(seen.position).not.toBeNull()
  const position = seen.position as Position
  position.current = 120
  await user.click(screen.getByRole('button', { name: 'Uscita finita' }))
  expect(screen.queryByTestId('sonda')).not.toBeInTheDocument()
  expect(node).not.toBeInTheDocument()
  expect(position.current).toBeNull()

  // Opening again mounts a fresh instance.
  rerender(<Harness open={true} />)
  expect(screen.getByText('presente')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Contatore: 0' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Contatore: 0' }))
  const second = screen.getByTestId('sonda')

  // The child comes back during the exit: the exiting node goes, a new one starts from zero.
  rerender(<Harness open={false} />)
  expect(screen.getByTestId('sonda')).toBe(second)
  expect(screen.getByText('in uscita')).toBeInTheDocument()
  rerender(<Harness open={true} />)
  expect(screen.getAllByTestId('sonda')).toHaveLength(1)
  expect(second).not.toBeInTheDocument()
  expect(screen.getByText('presente')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Contatore: 0' })).toBeInTheDocument()
})

test('presenza: fuori da SheetPresence il foglio è presente', async () => {
  const user = userEvent.setup()
  seen.position = null
  render(
    <StrictMode>
      <Probe />
    </StrictMode>,
  )
  expect(screen.getByText('presente')).toBeInTheDocument()
  expect(seen.position).not.toBeNull()
  expect((seen.position as Position | null)?.current).toBeNull()
  // onExited does nothing.
  await user.click(screen.getByRole('button', { name: 'Uscita finita' }))
  expect(screen.getByTestId('sonda')).toBeInTheDocument()
})
