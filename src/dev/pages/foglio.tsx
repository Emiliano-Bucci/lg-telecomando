import { useState } from 'react'
import { Toast } from '../../ui/feedback/Toast'
import { Sheet } from '../../ui/layout/Sheet'
import { SheetPresence } from '../../ui/layout/SheetPresence'

type Case = 'corto' | 'lungo' | 'rifiuta' | 'avviso'

function caseFromUrl(): Case {
  const name = new URLSearchParams(location.search).get('caso')
  return name === 'lungo' || name === 'rifiuta' || name === 'avviso' ? name : 'corto'
}

const top = { minHeight: 48, padding: '0 16px', borderRadius: 24, border: 0, background: 'var(--tasto)' }
const row = { minHeight: 72, margin: 0, display: 'flex', alignItems: 'center', boxShadow: 'inset 0 -1px var(--tasto-alto)' }

/**
 * Sheet test page at `/?pagina=foglio&caso=<name>`: `corto` (content that fits), `lungo` (40 rows),
 * `rifiuta` (onClose is counted but the sheet stays), `avviso` (low sheet with a notice).
 */
export default function Foglio() {
  const [name] = useState(caseFromUrl)
  const [open, setOpen] = useState(false)
  const [below, setBelow] = useState(0)
  const [closes, setCloses] = useState(0)
  const [taps, setTaps] = useState(0)

  function onClose() {
    setCloses((n) => n + 1)
    if (name !== 'rifiuta') setOpen(false)
  }

  return (
    <main style={{ padding: 20, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
      <button type="button" style={top} onClick={() => setOpen(true)}>
        Apri
      </button>
      <button type="button" style={top} onClick={() => setBelow((n) => n + 1)}>
        Sotto: {below}
      </button>
      <p>Chiusure: {closes}</p>
      <SheetPresence>
        {open && (
          <Sheet title="Prova" onClose={onClose}>
            <button type="button" className="riga" onClick={() => setTaps((n) => n + 1)}>
              Tocchi: {taps}
            </button>
            {(name === 'corto' || name === 'rifiuta') &&
              ['Prima riga', 'Seconda riga', 'Terza riga', 'Quarta riga'].map((text) => (
                <p key={text} style={row}>
                  {text}
                </p>
              ))}
            {name === 'lungo' &&
              Array.from({ length: 40 }, (_, i) => (
                <p key={i} style={row}>
                  Riga {i + 1}
                </p>
              ))}
            {name === 'avviso' && <Toast message="Avviso di prova." />}
          </Sheet>
        )}
      </SheetPresence>
    </main>
  )
}
