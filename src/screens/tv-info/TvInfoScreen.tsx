import { useEffect, useRef, useState } from 'react'
import type { ConnectionState, TvApi, TvInfo } from '../../tv/contract'
import { Header } from '../../ui/layout/Header'
import { Sheet } from '../../ui/layout/Sheet'
import { SheetPresence } from '../../ui/layout/SheetPresence'
import { STATE_LABEL } from '../remote/Header'
import './tv-info.css'

const MISSING = 'Non disponibile'

type Props = {
  tv: Pick<TvApi, 'info' | 'forget'>
  state: ConnectionState
  onBack: () => void
  /** Called once the TV has been forgotten: the app goes back to pairing. */
  onForgotten: () => void
}

/** Shows a value, or "Non disponibile" when the TV did not report it. */
const orMissing = (value: string | null | undefined): string => (value && value.trim() ? value : MISSING)

/** "La tua TV": state, address, model and wake from the phone; "Dimentica questa TV" asks before forgetting. */
export function TvInfoScreen({ tv, state, onBack, onForgotten }: Props) {
  const [info, setInfo] = useState<TvInfo | null>(null)
  const [read, setRead] = useState(false)
  const [asking, setAsking] = useState(false)
  const [forgetting, setForgetting] = useState(false)
  const [failed, setFailed] = useState(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    tv.info().then(
      (value) => {
        if (!alive.current) return
        setInfo(value)
        setRead(true)
      },
      () => {
        if (alive.current) setRead(true)
      },
    )
  }, [tv])

  function closeSheet() {
    if (forgetting) return
    setAsking(false)
    setFailed(false)
  }

  function forget() {
    setForgetting(true)
    setFailed(false)
    tv.forget().then(
      () => {
        if (!alive.current) return
        setForgetting(false)
        setAsking(false)
        onForgotten()
      },
      () => {
        if (!alive.current) return
        setForgetting(false)
        setFailed(true)
      },
    )
  }

  const name = info?.name?.trim() ? info.name : 'TV LG'
  const rows: [string, string][] = [
    ['Stato', STATE_LABEL[state]],
    ['Indirizzo', read ? orMissing(info?.address) : '…'],
    ['Modello', read ? orMissing(info?.model) : '…'],
    ['Accensione dal telefono', read ? (info?.wakeProven ? 'Funziona' : 'Da provare') : '…'],
  ]

  return (
    <div className="tvinfo-schermo">
      <Header title="La tua TV" onBack={onBack} />
      <div className="tvinfo-corpo">
        {read && <h2 className="tvinfo-nome">{name}</h2>}
        <dl className="tvinfo-dati" aria-busy={!read}>
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p className="tvinfo-sotto">
          Per accendere la TV dal telefono, l'opzione dev'essere attiva anche nelle impostazioni della TV.
        </p>
        <div className="tvinfo-spazio" />
        <button type="button" className="tvinfo-sec" onClick={() => setAsking(true)}>
          Dimentica questa TV
        </button>
      </div>
      <SheetPresence>
        {asking && (
          <Sheet title={`Dimenticare ${name}?`} onClose={closeSheet}>
            <p className="tvinfo-foglio-testo">
              Per usarla di nuovo dovrai accettare la richiesta sulla TV. I preferiti vengono cancellati.
            </p>
            {failed && (
              <p className="tvinfo-errore" role="alert">
                Non è stato possibile dimenticare la TV. Riprova.
              </p>
            )}
            <button type="button" className="tvinfo-pri" disabled={forgetting} onClick={forget}>
              Dimentica TV
            </button>
            <button type="button" className="tvinfo-sec" disabled={forgetting} onClick={closeSheet}>
              Annulla
            </button>
          </Sheet>
        )}
      </SheetPresence>
    </div>
  )
}
