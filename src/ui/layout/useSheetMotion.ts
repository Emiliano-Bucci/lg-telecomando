import { SpringValue } from '@react-spring/web'
import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useReducedMotion } from '../useReducedMotion'
import { releaseVelocity, shouldDismiss } from './shouldDismiss'
import type { SheetPosition } from './SheetPresence'

/** No bounce: the sheet stops at its target. */
const SPRING = { tension: 320, friction: 36, clamp: true }
/** Movement in px before a press becomes a drag, so that a tap stays a tap. */
const SLOP = 3
/** Samples older than this, in ms before the last move, do not count for the release velocity. */
const VELOCITY_WINDOW = 100
/** Highest release velocity handed to the spring, in px/ms. */
const MAX_VELOCITY = 4
/** After a drag, the click that may follow is swallowed for this long, in ms. */
const SWALLOW_CLICK = 350

type Options = {
  present: boolean
  onExited: () => void
  position: SheetPosition
  onClose: () => void
}

type Drag = {
  id: number
  startY: number
  startSheet: number
  dragging: boolean
  samples: { t: number; y: number }[]
  stop: () => void
}

/**
 * Motion of the bottom sheet: one animated value, y in px (0 open, the sheet height closed), drives the
 * sheet position and the backdrop opacity. Enters from the bottom edge, leaves towards it when `present`
 * becomes false, and follows the finger when dragged.
 */
export function useSheetMotion({ present, onExited, position, onClose }: Options) {
  const reduced = useReducedMotion()
  const sheetRef = useRef<HTMLDivElement>(null)
  const veilRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [y] = useState(() => new SpringValue(0))
  const height = useRef(0)
  const entered = useRef(false)
  const drag = useRef<Drag | null>(null)
  const swallow = useRef(0)
  const frames = useRef(0)
  const exitVelocity = useRef(0)
  const scrollsRef = useRef(false)
  const [scrolls, setScrolls] = useState(false)
  const [request, setRequest] = useState(0)
  const latest = useRef({ exiting: !present, reduced, onExited, onClose, position })

  useLayoutEffect(() => {
    latest.current = { exiting: !present, reduced, onExited, onClose, position }
  })

  function paint(value: number) {
    const sheet = sheetRef.current
    if (!sheet) return
    const h = height.current
    sheet.style.transform = `translateY(${value}px)`
    if (veilRef.current) {
      const opacity = h > 0 ? Math.min(1, Math.max(0, 1 - value / h)) : 1
      veilRef.current.style.opacity = String(opacity)
    }
    if (latest.current.exiting) latest.current.position.current = h - value
  }

  function measure() {
    const sheet = sheetRef.current
    height.current = sheet ? sheet.offsetHeight : 0
    const body = bodyRef.current
    const now = body ? body.scrollHeight > body.clientHeight + 1 : false
    if (now !== scrollsRef.current) {
      scrollsRef.current = now
      setScrolls(now)
    }
    return height.current
  }

  /** Springs y to `to` from where it is on screen, with a starting velocity in px/ms. */
  function animate(to: number, velocity: number, onDone?: () => void) {
    const h = measure()
    cancelFrames()
    if (latest.current.reduced || h === 0) {
      y.stop()
      y.set(to)
      paint(to)
      onDone?.()
      return
    }
    if (Math.abs(y.get() - to) < 0.5) {
      y.stop()
      y.set(to)
      paint(to)
      // Already there (e.g. closed before the first frame of the entry): the node still lives for a
      // painted frame, so that the exit is seen by the screen below and by assistive tools.
      if (onDone) {
        frames.current = requestAnimationFrame(() => {
          frames.current = requestAnimationFrame(() => {
            frames.current = 0
            onDone()
          })
        })
      }
      return
    }
    y.start({
      to,
      config: { ...SPRING, velocity },
      onChange: () => paint(y.get()),
      onRest: (result) => {
        if (result.finished) onDone?.()
      },
    })
  }

  function cancelFrames() {
    if (frames.current) cancelAnimationFrame(frames.current)
    frames.current = 0
  }

  function cancelDrag() {
    const current = drag.current
    if (!current) return
    drag.current = null
    current.stop()
  }

  /** Asks the parent to close: with `present` still true it refused, and the sheet goes back up. */
  function requestClose(velocity = 0) {
    if (latest.current.exiting) return
    cancelDrag()
    exitVelocity.current = velocity
    latest.current.onClose()
    setRequest((n) => n + 1)
  }

  // Entry, from the bottom edge or from where an exiting sheet had got to. Measured before the first paint.
  useLayoutEffect(() => {
    const h = measure()
    if (!entered.current) {
      entered.current = true
      const visible = position.current
      position.current = null
      const start = visible == null ? h : Math.min(h, Math.max(0, h - visible))
      y.set(start)
      paint(start)
    }
    if (latest.current.exiting === false) animate(0, 0)
    return () => {
      y.stop()
    }
  }, [])

  // Exit, from the current position and with the velocity of the release, if any.
  useLayoutEffect(() => {
    if (present) return
    cancelDrag()
    const velocity = Math.max(0, exitVelocity.current)
    exitVelocity.current = 0
    animate(measure(), velocity, () => latest.current.onExited())
  }, [present])

  // A close the parent did not accept: back to the open position.
  useLayoutEffect(() => {
    if (request === 0 || !present) return
    exitVelocity.current = 0
    animate(0, 0)
  }, [request])

  // The gesture area depends on whether the body scrolls: measured again when sizes change.
  useLayoutEffect(() => {
    const onResize = () => measure()
    window.addEventListener('resize', onResize)
    // A non-passive touchmove: while the sheet is dragged nothing else scrolls (also where touch-action is
    // not enough), and each move is handled before the browser moves on to the next one.
    const sheet = sheetRef.current
    const onTouchMove = (event: TouchEvent) => {
      if (drag.current?.dragging && event.cancelable) event.preventDefault()
    }
    sheet?.addEventListener('touchmove', onTouchMove, { passive: false })
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(onResize)
      const body = bodyRef.current
      if (sheet) observer.observe(sheet)
      if (body) {
        observer.observe(body)
        for (const child of Array.from(body.children)) observer.observe(child)
      }
    }
    return () => {
      window.removeEventListener('resize', onResize)
      sheet?.removeEventListener('touchmove', onTouchMove)
      observer?.disconnect()
    }
  }, [])

  useLayoutEffect(
    () => () => {
      cancelDrag()
      cancelFrames()
    },
    [],
  )

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (latest.current.exiting || drag.current) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const target = event.target as Element
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return
    if (scrollsRef.current && bodyRef.current?.contains(target)) return

    const sheet = sheetRef.current
    const current: Drag = {
      id: event.pointerId,
      startY: event.clientY,
      startSheet: y.get(),
      dragging: false,
      samples: [{ t: event.timeStamp, y: event.clientY }],
      stop: () => {
        window.removeEventListener('pointermove', onMove, true)
        window.removeEventListener('pointerup', onUp, true)
        window.removeEventListener('pointercancel', onUp, true)
        try {
          if (sheet?.hasPointerCapture?.(current.id)) sheet.releasePointerCapture(current.id)
        } catch {
          // The pointer is already gone.
        }
      },
    }

    function onMove(move: PointerEvent) {
      if (drag.current !== current || move.pointerId !== current.id) return
      const dy = move.clientY - current.startY
      if (!current.dragging) {
        if (Math.abs(dy) < SLOP) return
        current.dragging = true
        y.stop()
        current.startSheet = y.get()
        try {
          sheet?.setPointerCapture?.(current.id)
        } catch {
          // Capture is a nicety: without it the window listeners still follow the pointer.
        }
      }
      current.samples.push({ t: move.timeStamp, y: move.clientY })
      const last = move.timeStamp
      while (current.samples.length > 2 && current.samples[0].t < last - VELOCITY_WINDOW) current.samples.shift()
      const value = Math.max(0, current.startSheet + dy)
      y.set(value)
      paint(value)
    }

    function onUp(up: PointerEvent) {
      if (drag.current !== current || up.pointerId !== current.id) return
      drag.current = null
      current.stop()
      if (!current.dragging) return
      swallow.current = performance.now() + SWALLOW_CLICK

      const last = current.samples[current.samples.length - 1]
      const recent = current.samples.filter((s) => s.t >= last.t - VELOCITY_WINDOW)
      const first = recent[0]
      const measured = recent.length > 1 ? (last.y - first.y) / Math.max(1, last.t - first.t) : 0
      const stillMs = up.type === 'pointercancel' ? Infinity : up.timeStamp - last.t
      const velocity = Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, releaseVelocity(measured, stillMs)))
      const distance = y.get()
      const h = measure()
      if (shouldDismiss({ distance, velocity, height: h, stillMs })) requestClose(Math.max(0, velocity))
      else animate(0, Math.min(0, velocity))
    }

    drag.current = current
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
  }

  /** A press anywhere ends the swallowing of the click that follows a drag. */
  function onPointerDownCapture() {
    swallow.current = 0
  }

  /** The click that follows a drag is not a tap: neither on a button nor on the backdrop. */
  function onClickCapture(event: MouseEvent<HTMLDivElement>) {
    if (swallow.current === 0) return
    const active = performance.now() < swallow.current
    swallow.current = 0
    if (!active) return
    event.preventDefault()
    event.stopPropagation()
  }

  return {
    sheetRef,
    veilRef,
    bodyRef,
    exiting: !present,
    scrolls,
    requestClose,
    onPointerDown,
    onPointerDownCapture,
    onClickCapture,
  }
}
