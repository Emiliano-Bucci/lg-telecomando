import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MAX_FAVORITES, isFavorite } from '../../favorites/rules'
import { filterChannels } from '../../shared/ChannelList'
import type { Channel, Favorite, TvApi, TvApp, TvInput } from '../../tv/contract'
import { Spinner } from '../../ui/feedback/Spinner'
import { Icon } from '../../ui/icons'
import { Header } from '../../ui/layout/Header'
import { FavoritePicture } from './FavoritePicture'
import '../../shared/shared.css'
import './favorites.css'

type Props = {
  tv: Pick<TvApi, 'listApps' | 'listChannels' | 'listInputs'>
  favorites: readonly Favorite[]
  onAdd: (favorite: Favorite) => void
  onBack: () => void
}

type Kind = Favorite['kind']

/** What the TV sent: `null` while reading, `'error'` when it failed. */
type Loaded<T> = T[] | null | 'error'

const TYPES: readonly { kind: Kind; label: string }[] = [
  { kind: 'app', label: 'App' },
  { kind: 'channel', label: 'Canali' },
  { kind: 'input', label: 'Ingressi' },
]

const appFavorite = (app: TvApp): Favorite => ({ kind: 'app', id: app.id, title: app.title, number: null, icon: app.icon })
const channelFavorite = (c: Channel): Favorite => ({ kind: 'channel', id: c.id, title: c.name, number: c.number, icon: null })
const inputFavorite = (i: TvInput): Favorite => ({ kind: 'input', id: i.id, title: i.label, number: null, icon: null })

/** Reads a list from the TV once, with a retry. */
function useTvList<T>(read: () => Promise<T[]>, enabled: boolean): [Loaded<T>, () => void] {
  const [value, setValue] = useState<Loaded<T>>(null)
  const started = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = useCallback(() => {
    started.current = true
    setValue(null)
    read().then(
      (list) => alive.current && setValue(list),
      () => alive.current && setValue('error'),
    )
  }, [read])

  useEffect(() => {
    if (enabled && !started.current) load()
  }, [enabled, load])

  return [value, load]
}

type RowProps = {
  favorite: Favorite
  subtitle: string
  present: boolean
  full: boolean
  onAdd: (favorite: Favorite) => void
}

/** One item: a touch adds it; an item already among the favorites shows the check. */
function Row({ favorite, subtitle, present, full, onAdd }: RowProps) {
  return (
    <li>
      <button
        type="button"
        className="riga"
        aria-label={present ? undefined : `Aggiungi ${favorite.title}`}
        aria-disabled={present ? 'true' : undefined}
        disabled={!present && full}
        onClick={() => {
          if (!present) onAdd(favorite)
        }}
      >
        <FavoritePicture favorite={favorite} />
        <span className="riga-testo">
          <b>{favorite.title}</b>
          <small>{present ? 'Già tra i preferiti' : subtitle}</small>
        </span>
        <span className={`segno${present ? ' gia' : ''}`} aria-hidden="true">
          <Icon name={present ? 'ok' : 'piu'} size={28} stroke={present ? 1.8 : 2} />
        </span>
      </button>
    </li>
  )
}

function Reading<T>({ value, label, retry, children }: { value: Loaded<T>; label: string; retry: () => void; children: (list: T[]) => ReactNode }) {
  if (value === null) {
    return (
      <div className="preferiti-attesa">
        <Spinner label={label} />
      </div>
    )
  }
  if (value === 'error') {
    return (
      <div className="msg">
        <h3>Non è stato possibile leggere l'elenco.</h3>
        <p>
          <button type="button" onClick={retry} style={{ textDecoration: 'underline' }}>
            Riprova
          </button>
        </p>
      </div>
    )
  }
  return <>{children(value)}</>
}

/** Add favorite: the TV apps, channels (with the search) and inputs, already-present items marked. */
export function AddFavorite({ tv, favorites, onAdd, onBack }: Props) {
  const [kind, setKind] = useState<Kind>('app')
  const [query, setQuery] = useState('')
  const listApps = useCallback(() => tv.listApps(), [tv])
  const listChannels = useCallback(() => tv.listChannels(), [tv])
  const listInputs = useCallback(() => tv.listInputs(), [tv])
  const [apps, retryApps] = useTvList(listApps, kind === 'app')
  const [channels, retryChannels] = useTvList(listChannels, kind === 'channel')
  const [inputs, retryInputs] = useTvList(listInputs, kind === 'input')
  const full = favorites.length >= MAX_FAVORITES

  const shownChannels = useMemo(
    () => (Array.isArray(channels) ? filterChannels(channels, query) : []),
    [channels, query],
  )

  const row = (favorite: Favorite, subtitle: string) => (
    <Row
      key={favorite.id}
      favorite={favorite}
      subtitle={subtitle}
      present={isFavorite(favorites, favorite)}
      full={full}
      onAdd={onAdd}
    />
  )

  return (
    <>
      <Header title="Aggiungi preferito" onBack={onBack} />
      <div className="preferiti-corpo" role="tabpanel" aria-label={TYPES.find((t) => t.kind === kind)!.label}>
        {kind === 'app' && (
          <Reading value={apps} label="Lettura delle app" retry={retryApps}>
            {(list) => <ul className="preferiti-elenco">{list.map((a) => row(appFavorite(a), 'App'))}</ul>}
          </Reading>
        )}
        {kind === 'channel' && (
          <Reading value={channels} label="Lettura dei canali" retry={retryChannels}>
            {() => (
              <>
                {shownChannels.length > 0 ? (
                  <ul className="preferiti-elenco">{shownChannels.map((c) => row(channelFavorite(c), 'Canale'))}</ul>
                ) : (
                  <div className="msg">
                    <h3>Nessun canale per “{query.trim()}”</h3>
                    <p>Prova con il numero o con una parte del nome.</p>
                  </div>
                )}
                <label className={`cerca ${query ? 'pieno' : ''}`}>
                  <Icon name="cerca" size={26} />
                  <input
                    type="search"
                    inputMode="search"
                    enterKeyHint="search"
                    autoComplete="off"
                    placeholder="Cerca nome o numero"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {query && (
                    <button type="button" className="x" aria-label="Cancella la ricerca" onClick={() => setQuery('')}>
                      <Icon name="x" size={24} />
                    </button>
                  )}
                </label>
              </>
            )}
          </Reading>
        )}
        {kind === 'input' && (
          <Reading value={inputs} label="Lettura degli ingressi" retry={retryInputs}>
            {(list) => (
              <ul className="preferiti-elenco">
                {list.map((i) => row(inputFavorite(i), i.device ?? 'Nessun dispositivo'))}
              </ul>
            )}
          </Reading>
        )}
        <div className="seg" role="tablist" aria-label="Tipo di preferito">
          {TYPES.map((t) => (
            <button
              key={t.kind}
              type="button"
              role="tab"
              aria-selected={kind === t.kind}
              onClick={() => setKind(t.kind)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
    </>
  )
}
