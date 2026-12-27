// Where the user is in the app: the tab, a page over it, a sheet over the
// remote. Every layer opened gets an entry in the WebView history, so the
// phone's back closes the sheet first, then the page, then the tab.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Tab } from './ui/layout/TabBar'

export type Page = 'favorites' | 'add-favorite' | 'tv-info' | 'search'
export type SheetName = 'numbers' | 'inputs' | 'keyboard'

export interface Nav {
  tab: Tab
  page: Page | null
  sheet: SheetName | null
}

export const HOME: Nav = { tab: 'remote', page: null, sheet: null }

/** How many layers are open over the remote: one history entry each. */
export function depth(nav: Nav): number {
  return (nav.tab === 'remote' ? 0 : 1) + (nav.page ? 1 : 0) + (nav.sheet ? 1 : 0)
}

/** One step back: the sheet, then the page, then the tab. */
export function back(nav: Nav): Nav {
  if (nav.sheet) return { ...nav, sheet: null }
  if (nav.page) return { ...nav, page: null }
  if (nav.tab !== 'remote') return HOME
  return nav
}

/** Another tab replaces the current one; the remote closes everything. */
export function selectTab(nav: Nav, tab: Tab): Nav {
  if (tab === 'remote') return HOME
  if (nav.tab === tab && !nav.page && !nav.sheet) return nav
  return { tab, page: null, sheet: null }
}

export function openPage(nav: Nav, page: Page): Nav {
  return { ...nav, page, sheet: null }
}

export function openSheet(nav: Nav, sheet: SheetName): Nav {
  return { ...nav, sheet }
}

// A single listener for the whole app: the `popstate` caused by our own
// `history.go` (a layer closed from the screen) is skipped, any other one is
// the phone's back.
let pendingSkips = 0
let onBack: (() => void) | null = null
let listening = false

// Layers a screen opens on its own (an item sheet, the address form): the
// phone's back closes the last one before any layer of `Nav`.
const layers: { close: () => void }[] = []
let requestSync: (() => void) | null = null

/** While `open`, the phone's back calls `close` instead of leaving the screen. */
export function useBackLayer(open: boolean, close: () => void): void {
  const closeRef = useRef(close)
  closeRef.current = close
  // Before the paint: a back that comes as soon as the layer shows already closes it.
  useLayoutEffect(() => {
    if (!open) return
    const layer = { close: () => closeRef.current() }
    layers.push(layer)
    requestSync?.()
    return () => {
      const at = layers.indexOf(layer)
      if (at < 0) return
      layers.splice(at, 1)
      requestSync?.()
    }
  }, [open])
}

function listen() {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('popstate', () => {
    if (pendingSkips > 0) {
      pendingSkips--
      return
    }
    onBack?.()
  })
}

export interface Navigation {
  nav: Nav
  openPage(page: Page): void
  openSheet(sheet: SheetName): void
  selectTab(tab: Tab): void
  /** Closes the top layer, as the phone's back would. */
  close(): void
  /** Back to the remote without touching the history (e.g. the TV was forgotten). */
  reset(): void
}

export function useNavigation(): Navigation {
  const [nav, setNav] = useState<Nav>(HOME)
  const current = useRef<Nav>(HOME)
  /** How many of our entries the history holds now. */
  const entries = useRef(0)
  const scheduled = useRef(false)

  const apply = useCallback((next: Nav) => {
    current.current = next
    setNav(next)
  }, [])

  /**
   * Brings the history to the depth of the current layers, once per turn: a sheet
   * closed and a tab opened in the same touch (Canali in Numeri) leave one entry.
   */
  const sync = useCallback(() => {
    if (scheduled.current) return
    scheduled.current = true
    queueMicrotask(() => {
      scheduled.current = false
      const delta = depth(current.current) + layers.length - entries.current
      entries.current += delta
      if (delta > 0) {
        for (let i = 0; i < delta; i++) history.pushState({ telecomando: true }, '')
      } else if (delta < 0) {
        pendingSkips++
        history.go(delta)
      }
    })
  }, [])

  const go = useCallback(
    (next: Nav) => {
      apply(next)
      sync()
    },
    [apply, sync],
  )

  useEffect(() => {
    listen()
    const handler = () => {
      // The browser has already left one of our entries.
      entries.current = Math.max(0, entries.current - 1)
      const layer = layers.pop()
      if (layer) layer.close()
      else apply(back(current.current))
    }
    onBack = handler
    requestSync = sync
    // Layers opened by the children before this effect ran.
    if (layers.length > 0) sync()
    return () => {
      if (onBack === handler) onBack = null
      if (requestSync === sync) requestSync = null
    }
  }, [apply, sync])

  return useMemo(
    () => ({
      nav,
      openPage: (page) => go(openPage(current.current, page)),
      openSheet: (sheet) => go(openSheet(current.current, sheet)),
      selectTab: (tab) => go(selectTab(current.current, tab)),
      close: () => go(back(current.current)),
      reset: () => {
        entries.current = 0
        apply(HOME)
      },
    }),
    [nav, go, apply],
  )
}
