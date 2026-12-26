import type { ConnectionState } from '../../tv/contract'
import { Key } from '../../ui/keys'
import './remote.css'

export const STATE_LABEL: Record<ConnectionState, string> = {
  unpaired: 'Non abbinata',
  searching: 'Ricerca',
  awaiting_confirmation: 'Attesa di conferma',
  refused: 'Rifiutata',
  connecting: 'Connessione',
  connected: 'Connessa',
  reconnecting: 'Riconnessione',
  off: 'Spenta',
  waking: 'Accensione',
  unreachable: 'Non raggiungibile',
}

const ledClass = (state: ConnectionState) =>
  state === 'connected' ? 'led' : state === 'unreachable' || state === 'refused' ? 'led led--no' : 'led led--att'

type Props = {
  name: string
  state: ConnectionState
  /** Dims and disables the three round keys (TV off, unreachable…). */
  disabled?: boolean
  onOpenTvInfo: () => void
  onOpenSettings: () => void
  onOpenInputs: () => void
  onPowerOff: () => void
}

/** Top bar of the remote: TV name and state, settings, inputs and power. */
export function Header({ name, state, disabled = false, onOpenTvInfo, onOpenSettings, onOpenInputs, onPowerOff }: Props) {
  return (
    <header className="tv-barra">
      <button type="button" className="tv-nome" onClick={onOpenTvInfo}>
        <b>{name}</b>
        <small>
          <i className={ledClass(state)} aria-hidden="true" />
          {STATE_LABEL[state]}
        </small>
      </button>
      <Key variant="tondo" icon="ruota" label="Impostazioni della TV" disabled={disabled} onPress={onOpenSettings} />
      <Key variant="tondo" icon="hdmi" label="Ingressi" disabled={disabled} onPress={onOpenInputs} />
      <Key variant="tondo" icon="power" label="Spegni la TV" disabled={disabled} onPress={onPowerOff} />
    </header>
  )
}
