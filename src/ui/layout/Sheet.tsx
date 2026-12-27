import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { CloseIcon } from './icons'
import { useSheetPresence } from './SheetPresence'
import { useSheetMotion } from './useSheetMotion'
import './layout.css'

type Props = {
  title: string
  onClose: () => void
  children: ReactNode
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'

/**
 * Bottom sheet over a dimmed backdrop. Closes with X, a touch on the backdrop, Esc or a drag down.
 * Inside a SheetPresence it enters from the bottom edge and leaves towards it before being unmounted.
 */
export function Sheet({ title, onClose, children }: Props) {
  const titleId = useId()
  const presence = useSheetPresence()
  const motion = useSheetMotion({
    present: presence.present,
    onExited: presence.onExited,
    position: presence.position,
    onClose,
  })
  const { sheetRef: dialogRef, exiting, requestClose } = motion
  const previous = useRef<HTMLElement | null>(null)
  const exitingRef = useRef(exiting)
  const closeRef = useRef(requestClose)

  useLayoutEffect(() => {
    closeRef.current = requestClose
  })

  // The exit starts: the focus goes back to the element of before right away, not at the unmount.
  useLayoutEffect(() => {
    exitingRef.current = exiting
    if (exiting) previous.current?.focus?.({ preventScroll: true })
  }, [exiting])

  useEffect(() => {
    previous.current = document.activeElement as HTMLElement | null
    const first =
      dialogRef.current?.querySelector<HTMLElement>('[data-autofocus]') ??
      dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)
    ;(first ?? dialogRef.current)?.focus({ preventScroll: true })

    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape' && !exitingRef.current) closeRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (!exitingRef.current) previous.current?.focus?.()
    }
  }, [dialogRef])

  function onBackdrop(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget && !exitingRef.current) requestClose()
  }

  // Keeps Tab inside the sheet while it is open.
  function onTrap(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab' || !dialogRef.current) return
    const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div
      className="velo"
      onClick={onBackdrop}
      onClickCapture={motion.onClickCapture}
      onPointerDownCapture={motion.onPointerDownCapture}
      inert={exiting}
      aria-hidden={exiting ? 'true' : undefined}
      style={exiting ? { pointerEvents: 'none' } : undefined}
    >
      <div ref={motion.veilRef} className="velo-fondo" aria-hidden="true" />
      <div
        ref={dialogRef}
        className={motion.scrolls ? 'foglio scorre' : 'foglio'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onTrap}
        onPointerDown={motion.onPointerDown}
      >
        <header>
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="tondo" aria-label="Chiudi" onClick={() => requestClose()}>
            <CloseIcon />
          </button>
        </header>
        <div ref={motion.bodyRef} className="foglio-corpo">
          {children}
        </div>
      </div>
    </div>
  )
}
