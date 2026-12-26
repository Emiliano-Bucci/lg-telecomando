import { useEffect, useRef, useState, type ReactNode } from 'react'
import { isTvError, type ConnectionState, type TvApi } from '../../tv/contract'
import { Toast } from '../../ui/feedback/Toast'
import { Icon } from '../../ui/icons'
import { Header } from '../remote/Header'
import './status.css'

/** How long a notice stays on screen. */
const NOTICE_MS = 5000

type Props = {
  tv: TvApi
  tvName: string
  /** `off`, `waking` and `unreachable` have their own words; any other state is a connection in progress. */
  state: ConnectionState
  onOpenTvInfo: () => void
  onSearch: () => void
}

const noop = () => undefined

const NOT_ON = 'La TV non si è accesa.'
const NO_MAC = 'Accendila questa volta con il telecomando LG: l’app imparerà ad accenderla da sola.'

/**
 * What takes the place of the remote while the TV cannot be used. The disc, the
 * words and the keys have the same place in every state: from one to the next
 * only what they say changes.
 */
export function StatusScreen({ tv, tvName, state, onOpenTvInfo, onSearch }: Props) {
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
    command().catch((reason: unknown) => {
      if (mounted.current) setNotice(isTvError(reason) && reason.code === 'wake_unknown' ? NO_MAC : message)
    })
  }

  const wake = () => send(() => tv.powerOn(), NOT_ON)
  const resume = () => send(() => tv.resume(), 'Non riesco a collegarmi alla TV.')

  let title: string
  let text: string
  let keys: ReactNode
  if (state === 'off') {
    title = 'La TV sembra spenta'
    text = 'Tocca il pulsante per accenderla. Se la accendi in un altro modo, mi collego da solo.'
    keys = (
      <button type="button" onClick={resume}>
        Riprova a collegarti
      </button>
    )
  } else if (state === 'waking') {
    title = 'Accendo la TV'
    text = 'Può volerci qualche secondo.'
    keys = (
      <button type="button" onClick={() => send(() => tv.cancelWake(), 'Non riesco a interrompere l’accensione.')}>
        Annulla
      </button>
    )
  } else if (state === 'unreachable') {
    title = 'La TV non risponde'
    text = 'Tocca il pulsante per accenderla. Se è già accesa, controlla che il telefono sia sul wifi di casa.'
    keys = (
      <>
        <button type="button" onClick={resume}>
          Riprova
        </button>
        <button type="button" onClick={onSearch}>
          Cerca la TV
        </button>
      </>
    )
  } else {
    title = 'Mi collego alla TV'
    text = 'Un momento.'
    keys = (
      <button type="button" onClick={wake}>
        Accendi la TV
      </button>
    )
  }
  const canWake = state === 'off' || state === 'unreachable'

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
      <div className="stato">
        <div className="stato-centro">
          <button type="button" className="disco" aria-label="Accendi" disabled={!canWake} onClick={wake}>
            <Icon name="power" size={68} stroke={1.8} />
            {!canWake && (
              <svg className="gira" viewBox="0 0 100 100" aria-hidden="true">
                <circle cx="50" cy="50" r="48.5" pathLength="100" />
              </svg>
            )}
          </button>
          <div className="stato-testo" role="status">
            <h1>{title}</h1>
            <p>{text}</p>
          </div>
        </div>
        <div className="stato-tasti">{keys}</div>
      </div>
      {notice && <Toast message={notice} />}
    </div>
  )
}
