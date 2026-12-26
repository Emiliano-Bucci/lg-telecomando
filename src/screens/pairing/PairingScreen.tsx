import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useBackLayer } from '../../navigation'
import type { ConnectionState, TvApi, TvError, TvInfo } from '../../tv/contract'
import { isTvError } from '../../tv/contract'
import { Icon } from '../../ui/icons'
import { Header } from '../../ui/layout/Header'
import { ListRow } from '../../ui/layout/ListRow'
import { Toast } from '../../ui/feedback/Toast'
import '../../ui/feedback/feedback.css'
import { addressError } from './address'
import './pairing.css'

type Props = {
  tv: TvApi
  /** Connection state, from the TV's notifications. */
  state: ConnectionState
  /** Called when the TV has accepted. */
  onPaired?: (tv: TvInfo) => void
}

interface Target {
  address: string
  /** Name from the search; absent for an address typed by hand. */
  name?: string
}

type Origin = 'list' | 'manual'

type Phase =
  | { kind: 'searching' }
  | { kind: 'found' }
  | { kind: 'manual' }
  | { kind: 'pairing'; target: Target; from: Origin }
  | { kind: 'refused'; target: Target; from: Origin }

/** Error codes that mean the TV did not accept the request (refused or expired). */
const REFUSED_CODES = new Set(['refused', 'timeout', 'expired'])
const UNREACHABLE_MESSAGE = 'La TV a questo indirizzo non risponde. Controlla che sia accesa e sulla stessa rete.'
const GENERIC_MESSAGE = 'Non riesco a collegarmi alla TV.'

const COUNT_WORDS = ['nessuna', 'una', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci']

function foundText(count: number): string {
  const word = COUNT_WORDS[count] ?? String(count)
  return `Ho trovato ${word} TV LG sul wifi.`
}

function asError(reason: unknown): TvError {
  return isTvError(reason) ? reason : { code: 'unknown', message: GENERIC_MESSAGE }
}

/** First run: finds the TV on the wifi (or takes its address) and asks it to accept the app. */
export function PairingScreen({ tv, state, onPaired }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: 'searching' })
  const [found, setFound] = useState<TvInfo[]>([])
  const [address, setAddress] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** Every search or request gets a number: a late answer to an older one is ignored. */
  const request = useRef(0)
  const started = useRef(false)

  function search() {
    const id = ++request.current
    setNotice(null)
    setPhase({ kind: 'searching' })
    tv.discover().then(
      (list) => {
        if (id !== request.current) return
        setFound(list)
        setPhase({ kind: 'found' })
      },
      () => {
        if (id !== request.current) return
        setFound([])
        setPhase({ kind: 'found' })
      },
    )
  }

  useEffect(() => {
    if (started.current) return
    started.current = true
    search()
    // Only on the first mount: later searches are asked by the user.
  }, [])

  function back(from: Origin) {
    setPhase(from === 'manual' ? { kind: 'manual' } : { kind: 'found' })
  }

  function pair(target: Target, from: Origin) {
    const id = ++request.current
    setNotice(null)
    setFieldError(null)
    setPhase({ kind: 'pairing', target, from })
    const asked = target.name === undefined ? tv.pairWith(target.address) : tv.pairWith(target.address, target.name)
    asked.then(
      (info) => {
        if (id !== request.current) return
        onPaired?.(info)
      },
      (reason: unknown) => {
        if (id !== request.current) return
        const error = asError(reason)
        if (error.code === 'cancelled') {
          back(from)
        } else if (REFUSED_CODES.has(error.code)) {
          setPhase({ kind: 'refused', target, from })
        } else if (from === 'manual') {
          setFieldError(error.code === 'unreachable' ? UNREACHABLE_MESSAGE : error.message)
          setPhase({ kind: 'manual' })
        } else {
          setNotice(error.code === 'unreachable' ? 'La TV non risponde.' : error.message)
          setPhase({ kind: 'found' })
        }
      },
    )
  }

  function cancel(from: Origin) {
    // The answer to the request being cancelled no longer matters.
    request.current++
    back(from)
    tv.cancelPairing().catch(() => undefined)
  }

  function openManual() {
    request.current++
    setNotice(null)
    setPhase({ kind: 'manual' })
  }

  // One layer each: from the wait for an address typed by hand, back returns to the address.
  const manualOrigin = 'from' in phase && phase.from === 'manual'
  useBackLayer(phase.kind === 'manual' || manualOrigin, () => {
    request.current++
    setPhase({ kind: 'found' })
  })
  useBackLayer(phase.kind === 'pairing' || phase.kind === 'refused', () => {
    if (phase.kind === 'pairing') cancel(phase.from)
    else if (phase.kind === 'refused') back(phase.from)
  })

  function connect() {
    const error = addressError(address)
    if (error) {
      setFieldError(error)
      return
    }
    pair({ address: address.trim() }, 'manual')
  }

  function changeAddress(value: string) {
    setAddress(value)
    setFieldError(null)
  }

  const manual = (busy: boolean, onBack: () => void) => (
    <ManualAddress
      key="manual"
      value={address}
      error={fieldError}
      busy={busy}
      onChange={changeAddress}
      onSubmit={connect}
      onBack={onBack}
    />
  )

  // Every message screen is the same `Prompt`, with keyed buttons: a button that
  // stays from one screen to the next (e.g. "Inserisci l'indirizzo IP" when the
  // search ends) remains the same element under the finger.
  const prompt = (view: PromptView) => <Prompt key="prompt" {...view} />

  switch (phase.kind) {
    case 'searching':
      return prompt(searchingView(openManual))
    case 'found':
      return prompt(
        found.length === 0
          ? noTvView(search, openManual)
          : tvListView(found, notice, (t) => pair({ address: t.address, name: t.name }, 'list'), search, openManual),
      )
    case 'manual':
      return manual(false, () => setPhase({ kind: 'found' }))
    case 'pairing': {
      const { target, from } = phase
      if (state === 'awaiting_confirmation') return prompt(awaitingView(() => cancel(from)))
      // From the address screen the field stays (with its text) until the TV answers.
      if (from === 'manual' && state !== 'connecting') return manual(true, () => cancel(from))
      return prompt(connectingView(target, () => cancel(from)))
    }
    case 'refused': {
      const { target, from } = phase
      return prompt(refusedView(() => pair(target, from), search))
    }
  }
}

// Artboards.

interface Action {
  key: string
  kind: 'pri' | 'sec'
  label: string
  onClick: () => void
}

interface PromptView {
  art?: ReactNode
  title: string
  body?: ReactNode
  /** Rows between the message and the buttons. */
  list?: ReactNode
  actions: Action[]
  notice?: string | null
}

const MANUAL = "Inserisci l'indirizzo IP"
const SEARCH_AGAIN = 'Cerca di nuovo'

/** Artboard `ricerca`. */
function searchingView(onManual: () => void): PromptView {
  return {
    art: <SearchArt />,
    title: 'Cerco la TV sul wifi',
    body: <p>Accendi la TV e controlla che sia sulla stessa rete del telefono.</p>,
    actions: [{ key: 'manual', kind: 'sec', label: MANUAL, onClick: onManual }],
  }
}

/** Artboard `ricerca`, while connecting to the chosen TV. */
function connectingView(target: Target, onCancel: () => void): PromptView {
  return {
    art: <SearchArt />,
    title: target.name ? `Mi collego a ${target.name}` : 'Mi collego alla TV',
    body: <p>{target.address}</p>,
    actions: [{ key: 'cancel', kind: 'sec', label: 'Annulla', onClick: onCancel }],
  }
}

/** Artboard `tv-trovate`. */
function tvListView(
  tvs: TvInfo[],
  notice: string | null,
  onPick: (tv: TvInfo) => void,
  onSearch: () => void,
  onManual: () => void,
): PromptView {
  return {
    title: 'Quale TV vuoi comandare?',
    body: <p>{foundText(tvs.length)}</p>,
    list: (
      <div className="abbina-elenco">
        {tvs.map((t) => (
          <ListRow
            key={t.address}
            title={t.name}
            subtitle={t.address}
            leading={<Icon name="tvi" size={34} stroke={2} />}
            trailing={<Icon name="dx" size={26} />}
            onClick={() => onPick(t)}
          />
        ))}
      </div>
    ),
    actions: [
      { key: 'search', kind: 'sec', label: SEARCH_AGAIN, onClick: onSearch },
      { key: 'manual', kind: 'sec', label: MANUAL, onClick: onManual },
    ],
    notice,
  }
}

/** Artboard `nessuna-tv`. */
function noTvView(onSearch: () => void, onManual: () => void): PromptView {
  return {
    title: 'Nessuna TV trovata',
    body: (
      <ul className="abbina-lista">
        <li>La TV è accesa?</li>
        <li>Il telefono è sul wifi di casa, non sui dati mobili?</li>
        <li>TV e telefono sono sulla stessa rete? Le reti ospiti spesso li separano.</li>
      </ul>
    ),
    actions: [
      { key: 'search', kind: 'pri', label: SEARCH_AGAIN, onClick: onSearch },
      { key: 'manual', kind: 'sec', label: MANUAL, onClick: onManual },
    ],
  }
}

/** Artboard `attesa-conferma`. */
function awaitingView(onCancel: () => void): PromptView {
  return {
    art: <ConfirmArt />,
    title: 'Accetta la richiesta sulla TV',
    body: (
      <>
        <p>
          Sulla TV è comparso un messaggio. Confermalo con il telecomando LG: ti serve <b>solo questa volta</b>.
        </p>
        <p className="abbina-attesa" role="status">
          <svg className="gira" width="30" height="30" viewBox="0 0 24 24" fill="none" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
            <circle className="traccia" cx="12" cy="12" r="9.5" />
            <path className="arco" d="M12 2.5a9.5 9.5 0 0 1 9.5 9.5" />
          </svg>
          Aspetto la conferma
        </p>
      </>
    ),
    actions: [{ key: 'cancel', kind: 'sec', label: 'Annulla', onClick: onCancel }],
  }
}

/** Artboard `rifiutato`. */
function refusedView(onRetry: () => void, onOther: () => void): PromptView {
  return {
    art: <RefusedArt />,
    title: 'La TV non ha accettato',
    body: <p>La richiesta è stata rifiutata o è scaduta. Invia una nuova richiesta e scegli di accettare sulla TV.</p>,
    actions: [
      { key: 'retry', kind: 'pri', label: 'Invia di nuovo', onClick: onRetry },
      { key: 'other', kind: 'sec', label: "Scegli un'altra TV", onClick: onOther },
    ],
  }
}

/** Layout of every message artboard: illustration, title, text, rows, buttons at the bottom. */
function Prompt({ art, title, body, list, actions, notice }: PromptView) {
  return (
    <main className="abbina">
      <div className="abbina-corpo">
        <div className="abbina-msg">
          {art}
          <h1>{title}</h1>
          {body}
        </div>
        {list}
        <div className="abbina-azioni">
          {actions.map((a) => (
            <button key={a.key} type="button" className={`abbina-${a.kind}`} onClick={a.onClick}>
              {a.label}
            </button>
          ))}
        </div>
      </div>
      {notice && <Toast message={notice} />}
    </main>
  )
}

/** Artboards `ip-manuale` and `ip-errore`. */
function ManualAddress({
  value,
  error,
  busy,
  onChange,
  onSubmit,
  onBack,
}: {
  value: string
  error: string | null
  busy: boolean
  onChange: (value: string) => void
  onSubmit: () => void
  onBack: () => void
}) {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!busy) onSubmit()
  }

  return (
    <main className="abbina">
      <Header title="Indirizzo della TV" onBack={onBack} />
      <form className="abbina-corpo" onSubmit={submit} noValidate>
        <p className="abbina-sotto" id={hintId}>
          Sulla TV lo trovi nelle impostazioni di rete, alla voce indirizzo IP.
        </p>
        <input
          className={error ? 'abbina-campo err' : 'abbina-campo'}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          placeholder="192.168.1.42"
          aria-label="Indirizzo IP della TV"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        {error && (
          <p className="abbina-errore" id={errorId}>
            <Icon name="att" size={24} />
            {error}
          </p>
        )}
        <div className="abbina-spazio" />
        <button type="submit" className="abbina-pri" disabled={busy}>
          Collega
        </button>
      </form>
    </main>
  )
}

// Illustrations, from the artboards.

function TvFrame({ children }: { children: ReactNode }) {
  return (
    <svg className="abbina-art" width="200" height="140" viewBox="0 0 200 140" fill="none" aria-hidden="true">
      <rect className="schermo" x="4" y="4" width="192" height="114" rx="12" strokeWidth="5" />
      <path className="piede" d="M66 134h68" strokeWidth="7" strokeLinecap="round" />
      {children}
    </svg>
  )
}

function SearchArt() {
  return (
    <TvFrame>
      <g className="chiaro" strokeWidth="4" strokeLinecap="round">
        <path d="M88 78a17 17 0 0 1 24 0" />
        <path d="M74 63a37 37 0 0 1 52 0" />
        <path d="M60 48a57 57 0 0 1 80 0" />
      </g>
      <circle className="pieno" cx="100" cy="92" r="6" />
    </TvFrame>
  )
}

function ConfirmArt() {
  return (
    <TvFrame>
      <rect className="dialogo" x="34" y="28" width="132" height="66" rx="8" />
      <path className="righe" d="M50 45h100M50 57h64" strokeWidth="6" strokeLinecap="round" />
      <rect className="pieno" x="50" y="70" width="46" height="15" rx="7.5" />
      <rect className="spento" x="104" y="70" width="46" height="15" rx="7.5" />
    </TvFrame>
  )
}

function RefusedArt() {
  return (
    <TvFrame>
      <path className="rifiuto" d="M80 41l40 40M120 41L80 81" strokeWidth="8" strokeLinecap="round" />
    </TvFrame>
  )
}
