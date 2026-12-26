import { useEffect, useRef, useState } from 'react'
import type { AudioState, ConnectionState, TvApi } from '../../tv/contract'
import { Toast } from '../../ui/feedback/Toast'
import { Icon } from '../../ui/icons'
import { Header } from '../remote/Header'
import { Remote } from '../remote/Remote'
import '../remote/remote.css'
import './status.css'

/** How long a notice stays on screen. */
const NOTICE_MS = 4000

type Props = {
  tv: TvApi
  tvName: string
  /** `off`, `waking` and `unreachable` show a message; any other state shows the remote switched off. */
  state: ConnectionState
  audio: AudioState
  onOpenTvInfo: () => void
  onSearch: () => void
}

const noop = () => undefined

/** Spinning ring of the artboards; stops with prefers-reduced-motion. */
function Ring({ size }: { size: number }) {
  return (
    <svg className="gira" width={size} height={size} viewBox="0 0 24 24" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
      <circle className="anello-fondo" cx="12" cy="12" r="9.5" />
      <path className="anello-arco" d="M12 2.5a9.5 9.5 0 0 1 9.5 9.5" />
    </svg>
  )
}

/** What the remote shows while the TV is not connected: reconnecting, off, waking up or unreachable. */
export function StatusScreen({ tv, tvName, state, audio, onOpenTvInfo, onSearch }: Props) {
  const [notice, setNotice] = useState<string | null>(null)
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

  const send = (command: () => Promise<void>, message: string) => {
    setNotice(null)
    command().catch(() => {
      if (mounted.current) setNotice(message)
    })
  }

  const resume = () => send(() => tv.resume(), 'Non riesco a collegarmi alla TV.')

  let body
  if (state === 'off') {
    body = (
      <div className="stato-corpo">
        <div className="stato-msg">
          <h1>La TV sembra spenta</h1>
          <p>Se è già accesa, mi collego da solo appena risponde.</p>
        </div>
        <button type="button" className="accendi" onClick={() => send(() => tv.powerOn(), 'La TV non si è accesa.')}>
          <Icon name="power" size={72} stroke={1.9} />
          Accendi
        </button>
        <button type="button" className="stato-sec" onClick={resume}>
          Riprova a collegarti
        </button>
      </div>
    )
  } else if (state === 'waking') {
    body = (
      <div className="stato-corpo">
        <div className="stato-msg">
          <h1>Accendo la TV</h1>
          <p>Può volerci qualche secondo.</p>
        </div>
        <button type="button" className="accendi att" disabled>
          <Ring size={64} />
          Attendi
        </button>
        <button type="button" className="stato-sec" onClick={() => send(() => tv.cancelWake(), "Non riesco a interrompere l'accensione.")}>
          Annulla
        </button>
      </div>
    )
  } else if (state === 'unreachable') {
    body = (
      <div className="stato-corpo">
        <div className="stato-msg">
          <h1>La TV non risponde</h1>
          <ul className="stato-lista">
            <li>Accendila con il telecomando LG o con il tasto sulla TV.</li>
            <li>Controlla che il telefono sia sul wifi di casa.</li>
            <li>Se la TV ha cambiato indirizzo, cercala di nuovo.</li>
          </ul>
        </div>
        <button type="button" className="stato-pri" onClick={resume}>
          Riprova
        </button>
        <button type="button" className="stato-sec" onClick={onSearch}>
          Cerca la TV
        </button>
      </div>
    )
  } else {
    body = (
      <Remote
        audio={audio}
        disabled
        top={
          <div className="striscia" role="status">
            <Ring size={44} />
            <div>
              <b>Mi ricollego alla TV</b>
              <span>I tasti tornano attivi tra poco.</span>
            </div>
          </div>
        }
        onKey={noop}
        onVolumeUp={noop}
        onVolumeDown={noop}
        onMute={noop}
        onChannelUp={noop}
        onChannelDown={noop}
        onOpenNumbers={noop}
      />
    )
  }

  return (
    <div className="telecomando">
      <Header
        name={tvName}
        state={state}
        disabled
        onOpenTvInfo={onOpenTvInfo}
        onOpenSettings={noop}
        onOpenInputs={noop}
        onPowerOff={noop}
      />
      {body}
      {notice && <Toast message={notice} />}
    </div>
  )
}
