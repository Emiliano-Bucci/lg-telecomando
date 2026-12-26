import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useBackLayer } from '../../navigation'
import { MAX_FAVORITES, addFavorite, moveFavorite, removeFavorite } from '../../favorites/rules'
import type { Favorite, TvApi } from '../../tv/contract'
import { Toast } from '../../ui/feedback/Toast'
import { Icon } from '../../ui/icons'
import { Key } from '../../ui/keys'
import { Header } from '../../ui/layout/Header'
import { AddFavorite } from './AddFavorite'
import { FavoritePicture, favoriteKey } from './FavoritePicture'
import './favorites.css'

export type FavoritesTv = Pick<TvApi, 'saveFavorites' | 'listApps' | 'listChannels' | 'listInputs'>

type Props = {
  tv: FavoritesTv
  /** The favorites when the editor opens: from then on the editor owns the list. */
  favorites: Favorite[]
  /** Called with every list the TV has saved. */
  onChange: (favorites: Favorite[]) => void
  onClose: () => void
}

type Drag = { key: string; from: number; dy: number; step: number; pointer: number; startY: number }

const KIND_LABEL: Record<Favorite['kind'], string> = { app: 'App', channel: 'Canale', input: 'Ingresso' }

const ROW_HEIGHT = 72

function HandleIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false">
      <path d="M5 9h14M5 15h14" />
    </svg>
  )
}

/** Where a drag would drop the favorite. */
function dropIndex(drag: Drag, length: number): number {
  return Math.min(length - 1, Math.max(0, drag.from + Math.round(drag.dy / drag.step)))
}

/** Edit favorites: minus to remove, handle to reorder (drag or arrows), Add favorite. Every change is saved. */
export function FavoritesEditor({ tv, favorites, onChange, onClose }: Props) {
  const [list, setList] = useState<Favorite[]>(favorites)
  const [adding, setAdding] = useState(false)
  useBackLayer(adding, () => setAdding(false))
  const [failed, setFailed] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [drag, setDrag] = useState<Drag | null>(null)
  const confirmed = useRef<Favorite[]>(favorites)
  const lastSave = useRef(0)
  const alive = useRef(true)
  const listRef = useRef<HTMLUListElement>(null)
  const refocus = useRef<string | null>(null)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // After a move from the keyboard the handle keeps the focus, so the arrows can keep moving it.
  useLayoutEffect(() => {
    const key = refocus.current
    if (!key) return
    refocus.current = null
    const handles = listRef.current?.querySelectorAll<HTMLElement>('[data-handle]') ?? []
    const handle = Array.from(handles).find((h) => h.dataset.handle === key)
    if (handle && document.activeElement !== handle) handle.focus()
  }, [list])

  /** Shows the new list and saves it; if the TV refuses, the last saved list comes back. */
  function commit(next: Favorite[]) {
    setList(next)
    setFailed(false)
    const id = ++lastSave.current
    tv.saveFavorites(next).then(
      () => {
        if (!alive.current) return
        confirmed.current = next
        onChange(next)
      },
      () => {
        if (!alive.current || id !== lastSave.current) return
        setList(confirmed.current)
        setFailed(true)
        setAnnouncement('')
      },
    )
  }

  function move(from: number, to: number) {
    if (to < 0 || to >= list.length || to === from) return
    const item = list[from]
    commit(moveFavorite(list, from, to))
    setAnnouncement(`${item.title}, posizione ${to + 1} di ${list.length}`)
  }

  function onHandleKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
    if (delta === 0) return
    event.preventDefault()
    refocus.current = favoriteKey(list[index])
    move(index, index + delta)
  }

  function onHandleDown(event: PointerEvent<HTMLButtonElement>, index: number) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.preventDefault()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is a nicety: moves still arrive while the pointer stays on the handle.
    }
    const row = event.currentTarget.closest('li')
    const step = row?.getBoundingClientRect().height || ROW_HEIGHT
    setDrag({ key: favoriteKey(list[index]), from: index, dy: 0, step, pointer: event.pointerId, startY: event.clientY })
  }

  function onHandleMove(event: PointerEvent<HTMLButtonElement>) {
    if (!drag || event.pointerId !== drag.pointer) return
    setDrag({ ...drag, dy: event.clientY - drag.startY })
  }

  function onHandleUp(event: PointerEvent<HTMLButtonElement>) {
    if (!drag || event.pointerId !== drag.pointer) return
    const to = dropIndex(drag, list.length)
    setDrag(null)
    move(drag.from, to)
  }

  function remove(item: Favorite) {
    commit(removeFavorite(list, item))
    setAnnouncement(`${item.title} tolto dai preferiti`)
  }

  function add(item: Favorite) {
    const next = addFavorite(list, item)
    if (next.length === list.length) return
    commit(next)
    setAnnouncement(`${item.title} aggiunto ai preferiti`)
  }

  const full = list.length >= MAX_FAVORITES
  const target = drag ? dropIndex(drag, list.length) : -1

  function offset(index: number): number {
    if (!drag) return 0
    if (index === drag.from) return drag.dy
    if (drag.from < target && index > drag.from && index <= target) return -drag.step
    if (target < drag.from && index >= target && index < drag.from) return drag.step
    return 0
  }

  return (
    <div className="preferiti-schermo">
      {adding ? (
        <AddFavorite tv={tv} favorites={list} onAdd={add} onBack={() => setAdding(false)} />
      ) : (
        <>
          <Header title="Preferiti" onBack={onClose} />
          <div className="preferiti-corpo">
            <ul className="preferiti-elenco" ref={listRef}>
              {list.map((item, index) => {
                const key = favoriteKey(item)
                const dy = offset(index)
                return (
                  <li
                    key={key}
                    className={`riga mod${drag?.key === key ? ' trasc' : ''}`}
                    style={dy ? { transform: `translateY(${dy}px)` } : undefined}
                  >
                    <button type="button" className="tondo togli" aria-label={`Togli ${item.title}`} onClick={() => remove(item)}>
                      <Icon name="meno" size={28} stroke={2.4} />
                    </button>
                    <FavoritePicture favorite={item} />
                    <span className="riga-testo">
                      <b>{item.title}</b>
                      <small>{KIND_LABEL[item.kind]}</small>
                    </span>
                    <button
                      type="button"
                      className="tondo maniglia"
                      aria-label={`Sposta ${item.title}`}
                      data-handle={key}
                      onKeyDown={(e) => onHandleKey(e, index)}
                      onPointerDown={(e) => onHandleDown(e, index)}
                      onPointerMove={onHandleMove}
                      onPointerUp={onHandleUp}
                      onPointerCancel={() => setDrag(null)}
                    >
                      <HandleIcon />
                    </button>
                  </li>
                )
              })}
            </ul>
            <div className="preferiti-sotto">
              <p>
                {full
                  ? `${list.length} di ${MAX_FAVORITES}. Togline uno per aggiungerne un altro.`
                  : `${list.length} di ${MAX_FAVORITES}`}
              </p>
              {!full && <Key variant="secondario" icon="piu" label="Aggiungi preferito" onPress={() => setAdding(true)} />}
              <Key variant="primario" label="Fatto" onPress={onClose} />
            </div>
          </div>
        </>
      )}
      <p role="status" className="solo-lettore">
        {announcement}
      </p>
      {failed && <Toast message="La TV non ha salvato i preferiti: è tornato l'elenco di prima." />}
    </div>
  )
}
