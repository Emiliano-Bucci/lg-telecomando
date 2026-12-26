import { useEffect, useRef } from 'react'
import type { MouseEvent, PointerEvent } from 'react'

/** Hold time before the first repeat. */
export const REPEAT_DELAY_MS = 400
/** Time between repeats while the key stays down. */
export const REPEAT_INTERVAL_MS = 120
/** Hold time that turns a touch into a long press. */
export const LONG_PRESS_MS = 500

type Timers = { timeout?: ReturnType<typeof setTimeout>; interval?: ReturnType<typeof setInterval> }

function clear(timers: Timers) {
  clearTimeout(timers.timeout)
  clearInterval(timers.interval)
  timers.timeout = undefined
  timers.interval = undefined
}

function isMainPress(event: PointerEvent) {
  return event.isPrimary && event.button === 0
}

function capture(event: PointerEvent<HTMLElement>) {
  // Keeps the release on this element even if the finger slides a little.
  try {
    event.currentTarget.setPointerCapture?.(event.pointerId)
  } catch {
    // jsdom and some browsers refuse capture for synthetic pointers: not needed for the gesture.
  }
}

/**
 * Handlers for a key that sends its command on press and repeats it while held:
 * first repeat after 400 ms, then every 120 ms, until the pointer is released.
 * A keyboard activation (Enter / Space) sends the command once.
 */
export function useRepeat(onPress: () => void) {
  const action = useRef(onPress)
  action.current = onPress
  const timers = useRef<Timers>({})

  useEffect(() => {
    const t = timers.current
    return () => clear(t)
  }, [])

  const stop = () => clear(timers.current)

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!isMainPress(event)) return
      capture(event)
      stop()
      action.current()
      timers.current.timeout = setTimeout(() => {
        action.current()
        timers.current.interval = setInterval(() => action.current(), REPEAT_INTERVAL_MS)
      }, REPEAT_DELAY_MS)
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onLostPointerCapture: stop,
    onClick(event: MouseEvent<HTMLElement>) {
      // Pointer presses already sent the command; only keyboard clicks (detail 0) are left.
      if (event.detail === 0) action.current()
    },
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault()
    },
  }
}

type LongPressOptions = {
  onPress: () => void
  onLongPress: () => void
  delay?: number
}

/**
 * Handlers that tell a tap from a long press: held for 500 ms runs `onLongPress`
 * (while the finger is still down) and the click that follows the release is dropped;
 * otherwise the click runs `onPress`.
 */
export function useLongPress({ onPress, onLongPress, delay = LONG_PRESS_MS }: LongPressOptions) {
  const actions = useRef({ onPress, onLongPress })
  actions.current = { onPress, onLongPress }
  const timers = useRef<Timers>({})
  const longFired = useRef(false)

  useEffect(() => {
    const t = timers.current
    return () => clear(t)
  }, [])

  const cancel = () => clear(timers.current)

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      longFired.current = false
      if (!isMainPress(event)) return
      cancel()
      timers.current.timeout = setTimeout(() => {
        timers.current.timeout = undefined
        longFired.current = true
        actions.current.onLongPress()
      }, delay)
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClick() {
      if (longFired.current) {
        longFired.current = false
        return
      }
      actions.current.onPress()
    },
    onContextMenu(event: MouseEvent<HTMLElement>) {
      // The long press replaces the system menu.
      event.preventDefault()
    },
  }
}
