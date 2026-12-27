import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

/** Visible height of an exiting sheet in px, so that a sheet opened again rises from there. */
export type SheetPosition = { current: number | null }

export type SheetPresenceValue = {
  /** False while the sheet is going away: it animates out and then calls onExited. */
  present: boolean
  /** Called by the sheet when its exit is over: the node is unmounted. */
  onExited: () => void
  position: SheetPosition
}

const PresenceContext = createContext<SheetPresenceValue | null>(null)

function noop() {}

/** What the enclosing SheetPresence says; outside of one the sheet is always present. */
export function useSheetPresence(): SheetPresenceValue {
  const context = useContext(PresenceContext)
  const own = useRef<number | null>(null)
  const fallback = useMemo(() => ({ present: true, onExited: noop, position: own }), [])
  return context ?? fallback
}

type Mode = 'open' | 'exiting' | 'gone'

function isShown(children: ReactNode) {
  return children !== null && children !== undefined && children !== false && children !== true && children !== ''
}

/** Keeps its child mounted after it becomes false, with `present: false`, until the child calls `onExited`.
 * A child that comes back during the exit is a fresh instance. */
export function SheetPresence({ children }: { children?: ReactNode }) {
  const shown = isShown(children)
  const [mode, setMode] = useState<Mode>(shown ? 'open' : 'gone')
  const [key, setKey] = useState(0)
  const [leaving, setLeaving] = useState<ReactNode>(null)
  const last = useRef<ReactNode>(shown ? children : null)
  const position = useRef<number | null>(null)

  useLayoutEffect(() => {
    if (shown) last.current = children
  })

  // State derived from the children, updated during render so that no frame shows the wrong thing.
  if (shown && mode !== 'open') {
    setMode('open')
    setKey(key + 1)
    setLeaving(null)
  } else if (!shown && mode === 'open') {
    setMode('exiting')
    setLeaving(last.current)
  }

  const onExited = useRef(() => {
    position.current = null
    setMode((now) => (now === 'exiting' ? 'gone' : now))
    setLeaving(null)
  }).current

  const present = shown
  const value = useMemo<SheetPresenceValue>(
    () => ({ present, onExited: present ? noop : onExited, position }),
    [present, onExited],
  )

  const content = shown ? children : mode === 'exiting' ? leaving : null
  return (
    <PresenceContext.Provider key={key} value={value}>
      {content}
    </PresenceContext.Provider>
  )
}
