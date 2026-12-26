import { useEffect, useRef, useState } from 'react'
import type { AudioState, ConnectionState, Favorite, Key as TvKey, TvApi } from '../../tv/contract'
import { Toast } from '../../ui/feedback/Toast'
import { Favorites } from './Favorites'
import { Header } from './Header'
import { Remote } from './Remote'
import './remote.css'

/** How long a notice stays on screen. */
export const NOTICE_MS = 4000

type Notice = { message: string; retry?: () => void }

type Props = {
  tv: TvApi
  tvName: string
  state: ConnectionState
  audio: AudioState
  favorites: Favorite[]
  onOpenNumbers: () => void
  onOpenKeyboard: () => void
  onOpenInputs: () => void
  onEditFavorites: () => void
  onAddFavorite: () => void
  onOpenTvInfo: () => void
}

const KEY_FAILED = 'La TV non ha eseguito il comando.'

function openFavorite(tv: TvApi, favorite: Favorite) {
  if (favorite.kind === 'app') return tv.launchApp(favorite.id)
  if (favorite.kind === 'channel') return tv.openChannel(favorite.id)
  return tv.switchInput(favorite.id)
}

/** The opening screen: TV bar, favorites and remote keys, all within reach of the thumb. */
export function RemoteScreen({
  tv,
  tvName,
  state,
  audio,
  favorites,
  onOpenNumbers,
  onOpenKeyboard,
  onOpenInputs,
  onEditFavorites,
  onAddFavorite,
  onOpenTvInfo,
}: Props) {
  const [notice, setNotice] = useState<Notice | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  /** Sends a command; on failure shows a notice, with Riprova when `retryable`. */
  const send = (command: () => Promise<void>, message = KEY_FAILED, retryable = false) => {
    command().catch(() => {
      if (!mounted.current) return
      const retry = retryable
        ? () => {
            setNotice(null)
            send(command, message, true)
          }
        : undefined
      setNotice({ message, retry })
    })
  }

  // The connection dropped for a moment: everything stays in place, switched off.
  const disabled = state !== 'connected'

  const key = (k: TvKey) => send(() => tv.key(k))

  return (
    <div className="telecomando">
      <Header
        name={tvName}
        state={state}
        disabled={disabled}
        onOpenTvInfo={onOpenTvInfo}
        onOpenSettings={() => key('MENU')}
        onOpenInputs={onOpenInputs}
        onPowerOff={() => send(() => tv.powerOff(), 'La TV non si è spenta.')}
      />
      <Remote
        audio={audio}
        disabled={disabled}
        top={
          <Favorites
            disabled={disabled}
            favorites={favorites}
            onOpen={(favorite) => send(() => openFavorite(tv, favorite), `La TV non ha aperto ${favorite.title}.`, true)}
            onEdit={onEditFavorites}
            onAdd={onAddFavorite}
          />
        }
        onKey={key}
        onVolumeUp={() => send(() => tv.volumeUp())}
        onVolumeDown={() => send(() => tv.volumeDown())}
        onMute={(muted) => send(() => tv.setMute(muted))}
        onChannelUp={() => send(() => tv.channelUp())}
        onChannelDown={() => send(() => tv.channelDown())}
        onOpenNumbers={onOpenNumbers}
        onOpenKeyboard={onOpenKeyboard}
      />
      {notice && <Toast message={notice.message} actionLabel={notice.retry ? 'Riprova' : undefined} onAction={notice.retry} />}
    </div>
  )
}
