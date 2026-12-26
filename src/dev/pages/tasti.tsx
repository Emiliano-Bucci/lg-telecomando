import { useState } from 'react'
import { Icon } from '../../ui/icons'
import { Key, useLongPress } from '../../ui/keys'

/** Isolated page with every kind of key, opened at `/?pagina=tasti`. */
export default function Tasti() {
  const [last, setLast] = useState('Nessun comando')
  const [volume, setVolume] = useState(14)
  const [muted, setMuted] = useState(false)
  const longPress = useLongPress({
    onPress: () => setLast('Apri Netflix'),
    onLongPress: () => setLast('Modifica Netflix'),
  })

  return (
    <main style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 412, margin: '0 auto' }}>
      <h1 style={{ fontSize: 24, margin: 0 }}>Tasti</h1>
      <p role="status" style={{ margin: 0, color: 'var(--testo-2)' }}>
        {last} · volume {volume}
      </p>

      <div style={{ display: 'flex', gap: 12 }}>
        <Key variant="tondo" icon="ruota" label="Impostazioni della TV" onPress={() => setLast('Impostazioni')} />
        <Key variant="tondo" icon="hdmi" label="Ingressi" onPress={() => setLast('Ingressi')} />
        <Key variant="tondo" icon="power" label="Spegni la TV" onPress={() => setLast('Spegni')} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
        <Key icon="piu" label="Alza il volume" repeat onPress={() => setVolume((v) => Math.min(100, v + 1))} />
        <Key icon="meno" label="Abbassa il volume" repeat onPress={() => setVolume((v) => Math.max(0, v - 1))} />
        <Key icon="muto" label="Muto" on={muted} onPress={() => setMuted((m) => !m)} />
        <Key icon="indietro" label="Indietro" onPress={() => setLast('Indietro')} />
        <Key icon="home" label="Home" onPress={() => setLast('Home')} />
        <Key icon="num" label="Numeri" onPress={() => setLast('Numeri')} />
      </div>

      <button
        type="button"
        {...longPress}
        className="key"
        style={{ height: 94, borderRadius: 20, background: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 14, fontWeight: 500 }}
      >
        <span style={{ width: 58, height: 58, borderRadius: 19, background: 'var(--tasto)', display: 'grid', placeItems: 'center' }}>
          <Icon name="app" size={28} />
        </span>
        Netflix
      </button>

      <Key variant="primario" label="Cerca di nuovo" onPress={() => setLast('Cerca di nuovo')} />
      <Key variant="secondario" label="Inserisci l'indirizzo IP" onPress={() => setLast('Indirizzo IP')} />
    </main>
  )
}
