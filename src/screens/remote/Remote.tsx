import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { AudioState, Key as TvKey } from '../../tv/contract'
import { Icon, type IconName } from '../../ui/icons'
import { Key, useRepeat } from '../../ui/keys'
import './remote.css'

type PadProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'children'> & {
  label: string
  icon: IconName
  iconSize: number
  stroke?: number
  repeat?: boolean
  onPress: () => void
}

/** Icon-only key of the cross, volume and channel blocks; repeats while held when asked. */
function PadKey({ label, icon, iconSize, stroke = 1.8, repeat = false, onPress, className, ...rest }: PadProps) {
  const repeatHandlers = useRepeat(onPress)
  const handlers = repeat ? repeatHandlers : { onClick: () => onPress() }
  return (
    <button type="button" aria-label={label} className={['pad', className ?? ''].filter(Boolean).join(' ')} {...rest} {...handlers}>
      <Icon name={icon} size={iconSize} stroke={stroke} />
    </button>
  )
}

type Props = {
  audio: AudioState
  /** Dims and disables every key (TV off, reconnecting…). */
  disabled?: boolean
  /** Shown above the keys: the favorites, or what replaces them. */
  top?: ReactNode
  onKey: (key: TvKey) => void
  onVolumeUp: () => void
  onVolumeDown: () => void
  onMute: (muted: boolean) => void
  onChannelUp: () => void
  onChannelDown: () => void
  onOpenNumbers: () => void
  onOpenKeyboard: () => void
}

/** Keys of the remote: cross with OK, volume, Indietro, Home, Muto, channel, Scrivi and Numeri. */
export function Remote({
  audio,
  disabled = false,
  top,
  onKey,
  onVolumeUp,
  onVolumeDown,
  onMute,
  onChannelUp,
  onChannelDown,
  onOpenNumbers,
  onOpenKeyboard,
}: Props) {
  return (
    <div className="tele-corpo">
      {top}
      <div className={`comandi${disabled ? ' spento' : ''}`}>
        <div className="croce">
          <PadKey className="su" label="Su" icon="su" iconSize={38} repeat disabled={disabled} onPress={() => onKey('UP')} />
          <PadKey className="giu" label="Giù" icon="giu" iconSize={38} repeat disabled={disabled} onPress={() => onKey('DOWN')} />
          <PadKey className="sx" label="Sinistra" icon="sx" iconSize={38} repeat disabled={disabled} onPress={() => onKey('LEFT')} />
          <PadKey className="dx" label="Destra" icon="dx" iconSize={38} repeat disabled={disabled} onPress={() => onKey('RIGHT')} />
          <button type="button" className="pad ok" disabled={disabled} onClick={() => onKey('ENTER')}>
            OK
          </button>
        </div>

        <div className="vol">
          <PadKey label="Alza il volume" icon="piu" iconSize={36} stroke={2} repeat disabled={disabled} onPress={onVolumeUp} />
          <div className="vol-valore">
            <b className={audio.muted ? 'vol-muto' : undefined}>{audio.volume ?? '–'}</b>
            <span>{audio.muted ? 'Muto' : 'Volume'}</span>
          </div>
          <PadKey label="Abbassa il volume" icon="meno" iconSize={36} stroke={2} repeat disabled={disabled} onPress={onVolumeDown} />
        </div>

        <Key icon="indietro" label="Indietro" disabled={disabled} onPress={() => onKey('BACK')} />
        <Key icon="home" label="Home" disabled={disabled} onPress={() => onKey('HOME')} />
        <Key icon="muto" label="Muto" on={audio.muted} disabled={disabled} onPress={() => onMute(!audio.muted)} />

        <div className="ultima">
          <div className="canale">
            <PadKey label="Canale giù" icon="giu" iconSize={32} disabled={disabled} onPress={onChannelDown} />
            <span>Canale</span>
            <PadKey label="Canale su" icon="su" iconSize={32} disabled={disabled} onPress={onChannelUp} />
          </div>
          <Key icon="tastiera" label="Scrivi" disabled={disabled} onPress={onOpenKeyboard} />
          <Key icon="num" label="Numeri" disabled={disabled} onPress={onOpenNumbers} />
        </div>
      </div>
    </div>
  )
}
