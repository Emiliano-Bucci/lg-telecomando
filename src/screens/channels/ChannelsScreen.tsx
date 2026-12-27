import { useCallback, useEffect, useRef, useState } from 'react'
import { ChannelList } from '../../shared/ChannelList'
import { ItemSheet } from '../../shared/ItemSheet'
import type { Channel, Favorite, TvApi } from '../../tv/contract'
import { Spinner } from '../../ui/feedback/Spinner'
import { Toast } from '../../ui/feedback/Toast'
import { Header } from '../../ui/layout/Header'
import { SheetPresence } from '../../ui/layout/SheetPresence'
import './channels.css'

/** How long a notice stays on screen. */
export const NOTICE_MS = 4000

/** Skeleton rows shown while the TV reads its channels, as in the artboard. */
const PLACEHOLDER_ROWS = 9

type Notice = { message: string; retry: () => void }

type Props = {
  tv: Pick<TvApi, 'listChannels' | 'openChannel'>
  favorites: readonly Favorite[]
  onAddFavorite: (item: Favorite) => void
  onRemoveFavorite: (item: Favorite) => void
  onEditFavorites: () => void
}

/** A channel as a favorite item: titled with its name, carrying its number. */
export function channelFavorite(channel: Channel): Favorite {
  return { kind: 'channel', id: channel.id, title: channel.name, number: channel.number, icon: null }
}

/** Channels tab: the TV's channels with the search at the bottom; a touch opens, a long press offers favorites. */
export function ChannelsScreen({ tv, favorites, onAddFavorite, onRemoveFavorite, onEditFavorites }: Props) {
  const [channels, setChannels] = useState<Channel[] | null>(null)
  const [held, setHeld] = useState<Channel | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  const load = useCallback(() => {
    setNotice(null)
    setChannels(null)
    tv.listChannels().then(
      (list) => {
        if (alive.current) setChannels(list)
      },
      () => {
        if (!alive.current) return
        setChannels([])
        setNotice({ message: 'Non è stato possibile leggere i canali.', retry: load })
      },
    )
  }, [tv])

  useEffect(() => {
    load()
  }, [load])

  /** Opens a channel; on failure a notice offers to try again. */
  const open = useCallback(
    (channel: Channel): Promise<void> => {
      setNotice(null)
      return tv.openChannel(channel.id).catch(() => {
        if (!alive.current) return
        setNotice({
          message: `La TV non ha aperto ${channel.name}.`,
          retry: () => {
            void open(channel)
          },
        })
      })
    },
    [tv],
  )

  let body
  if (channels === null) {
    body = (
      <div className="canali-attesa">
        <p className="canali-sotto">
          <Spinner label="Lettura dei canali" size={24} />
          Leggo i canali dalla TV
        </p>
        {Array.from({ length: PLACEHOLDER_ROWS }, (_, i) => (
          <div key={i} className="canali-osso" aria-hidden="true" />
        ))}
      </div>
    )
  } else if (channels.length === 0) {
    body = (
      <>
        <div className="msg">
          <h3>Nessun canale sulla TV</h3>
          <p>Avvia la ricerca dei canali dalle impostazioni della TV, poi rileggi l'elenco qui.</p>
        </div>
        <button type="button" className="canali-pri" onClick={load}>
          Leggi di nuovo
        </button>
      </>
    )
  } else {
    body = (
      <ChannelList
        channels={channels}
        onSelect={(channel) => {
          void open(channel)
        }}
        onLongPress={setHeld}
      />
    )
  }

  return (
    <div className="canali-scheda">
      <Header title="Canali" />
      <div className="canali-corpo">{body}</div>
      <SheetPresence>
        {held && (
          <ItemSheet
            item={channelFavorite(held)}
            favorites={favorites}
            onAdd={(item) => {
              onAddFavorite(item)
              setHeld(null)
            }}
            onRemove={(item) => {
              onRemoveFavorite(item)
              setHeld(null)
            }}
            onEditFavorites={() => {
              setHeld(null)
              onEditFavorites()
            }}
            onOpen={() => open(held)}
            onClose={() => setHeld(null)}
          />
        )}
      </SheetPresence>
      {notice && <Toast message={notice.message} actionLabel="Riprova" onAction={notice.retry} />}
    </div>
  )
}
