import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Key, useLongPress } from '.'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

test('tasto: ripete finché è premuto', () => {
  const onPress = vi.fn()
  render(<Key label="Volume su" repeat onPress={onPress} />)
  const key = screen.getByRole('button', { name: 'Volume su' })

  fireEvent.pointerDown(key, { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true })
  // The first command goes out on press.
  expect(onPress).toHaveBeenCalledTimes(1)

  // No repeat before 400 ms.
  advance(399)
  expect(onPress).toHaveBeenCalledTimes(1)

  // First repeat at 400 ms, then every 120 ms.
  advance(1)
  expect(onPress).toHaveBeenCalledTimes(2)
  advance(119)
  expect(onPress).toHaveBeenCalledTimes(2)
  advance(1)
  expect(onPress).toHaveBeenCalledTimes(3)
  advance(120)
  expect(onPress).toHaveBeenCalledTimes(4)
  advance(60)

  // Release stops the repeat.
  fireEvent.pointerUp(key, { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true })
  advance(2000)
  expect(onPress).toHaveBeenCalledTimes(4)

  // A short tap sends the command once and never repeats.
  onPress.mockClear()
  fireEvent.pointerDown(key, { pointerId: 2, button: 0, pointerType: 'touch', isPrimary: true })
  advance(200)
  fireEvent.pointerUp(key, { pointerId: 2, button: 0, pointerType: 'touch', isPrimary: true })
  advance(2000)
  expect(onPress).toHaveBeenCalledTimes(1)
})

function Tile({ onPress, onLongPress }: { onPress: () => void; onLongPress: () => void }) {
  const handlers = useLongPress({ onPress, onLongPress })
  return (
    <button type="button" {...handlers}>
      Netflix
    </button>
  )
}

test('pressione lunga: esclude il tocco', () => {
  const onPress = vi.fn()
  const onLongPress = vi.fn()
  render(<Tile onPress={onPress} onLongPress={onLongPress} />)
  const tile = screen.getByRole('button', { name: 'Netflix' })

  // Held for 500 ms: the long action, without lifting the finger.
  fireEvent.pointerDown(tile, { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true })
  advance(499)
  expect(onLongPress).not.toHaveBeenCalled()
  advance(1)
  expect(onLongPress).toHaveBeenCalledTimes(1)

  // Lifting the finger (and the click the browser fires after it) must not run the short action.
  fireEvent.pointerUp(tile, { pointerId: 1, button: 0, pointerType: 'touch', isPrimary: true })
  fireEvent.click(tile, { button: 0, detail: 1 })
  advance(1000)
  expect(onPress).not.toHaveBeenCalled()
  expect(onLongPress).toHaveBeenCalledTimes(1)

  // A short tap runs only the short action.
  fireEvent.pointerDown(tile, { pointerId: 2, button: 0, pointerType: 'touch', isPrimary: true })
  advance(200)
  fireEvent.pointerUp(tile, { pointerId: 2, button: 0, pointerType: 'touch', isPrimary: true })
  fireEvent.click(tile, { button: 0, detail: 1 })
  advance(1000)
  expect(onPress).toHaveBeenCalledTimes(1)
  expect(onLongPress).toHaveBeenCalledTimes(1)
})
