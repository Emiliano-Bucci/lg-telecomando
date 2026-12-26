import { useMemo, useRef, useState, type ReactNode } from 'react'
import type { Channel } from '../tv/contract'
import { Icon } from '../ui/icons'
import './shared.css'

type Props = {
  channels: readonly Channel[]
  /** What a touch on a row does (open on the TV, add to favorites…). */
  onSelect: (channel: Channel) => void
  /** Optional mark on the right of each row. */
  trailing?: (channel: Channel) => ReactNode
  /** Optional long press on a row (e.g. the item sheet). */
  onLongPress?: (channel: Channel) => void
}

const LONG_PRESS_MS = 500

/** Channels matching the search: the name contains it (any case), or the number starts with it. */
export function filterChannels(channels: readonly Channel[], query: string): Channel[] {
  const q = query.trim().toLocaleLowerCase('it')
  if (!q) return [...channels]
  return channels.filter((c) => c.number.startsWith(q) || c.name.toLocaleLowerCase('it').includes(q))
}

function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim()
  const at = q ? text.toLocaleLowerCase('it').indexOf(q.toLocaleLowerCase('it')) : -1
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  )
}

/** Channel list with the search at the bottom, shared by the Channels tab and Add favorite. */
export function ChannelList({ channels, onSelect, trailing, onLongPress }: Props) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pressed = useRef(false)
  const shown = useMemo(() => filterChannels(channels, query), [channels, query])

  function startPress(channel: Channel) {
    if (!onLongPress) return
    pressed.current = false
    timer.current = setTimeout(() => {
      pressed.current = true
      onLongPress(channel)
    }, LONG_PRESS_MS)
  }

  function endPress() {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }

  function onClick(channel: Channel) {
    if (pressed.current) {
      pressed.current = false
      return
    }
    onSelect(channel)
  }

  function clear() {
    setQuery('')
    inputRef.current?.focus()
  }

  return (
    <div className="canali">
      {shown.length > 0 ? (
        <div className="canali-elenco">
          {shown.map((c) => (
            <button
              key={c.id}
              type="button"
              className="can"
              onClick={() => onClick(c)}
              onPointerDown={() => startPress(c)}
              onPointerUp={endPress}
              onPointerLeave={endPress}
              onPointerCancel={endPress}
              onContextMenu={onLongPress ? (e) => e.preventDefault() : undefined}
            >
              <i>{c.number}</i>{' '}
              <span>
                <Highlight text={c.name} query={query} />
              </span>
              {trailing?.(c)}
            </button>
          ))}
        </div>
      ) : (
        <div className="msg">
          <h3>Nessun canale per “{query.trim()}”</h3>
          <p>Prova con il numero o con una parte del nome.</p>
        </div>
      )}
      <label className={`cerca ${query ? 'pieno' : ''}`}>
        <Icon name="cerca" size={26} />
        <input
          ref={inputRef}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          placeholder="Cerca nome o numero"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button type="button" className="x" aria-label="Cancella la ricerca" onClick={clear}>
            <Icon name="x" size={24} />
          </button>
        )}
      </label>
    </div>
  )
}
