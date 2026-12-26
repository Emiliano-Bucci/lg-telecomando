import type { ButtonHTMLAttributes } from 'react'
import { Icon, type IconName } from '../icons'
import { useRepeat } from './gestures'
import './keys.css'

export { useLongPress, useRepeat, LONG_PRESS_MS, REPEAT_DELAY_MS, REPEAT_INTERVAL_MS } from './gestures'

/**
 * - `tasto`: remote key, icon above the label (Indietro, Home, Muto…).
 * - `primario` / `secondario`: full-width action of a screen.
 * - `tondo`: 56 px round key with the icon only; the label becomes its accessible name.
 */
export type KeyVariant = 'tasto' | 'primario' | 'secondario' | 'tondo'

type KeyProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'children'> & {
  label: string
  onPress: () => void
  variant?: KeyVariant
  icon?: IconName
  /** Repeats the command while the key stays pressed (volume, channel, arrows). */
  repeat?: boolean
  /** Lit state, like Muto while the TV is muted. */
  on?: boolean
}

const iconSize: Record<KeyVariant, number> = { tasto: 30, primario: 26, secondario: 26, tondo: 28 }

export function Key({ label, onPress, variant = 'tasto', icon, repeat = false, on, className, ...rest }: KeyProps) {
  const repeatHandlers = useRepeat(onPress)
  const handlers = repeat ? repeatHandlers : { onClick: () => onPress() }
  const iconOnly = variant === 'tondo' && icon !== undefined
  const classes = ['key', `key--${variant}`, on ? 'key--on' : '', className ?? ''].filter(Boolean).join(' ')

  return (
    <button
      type="button"
      className={classes}
      aria-label={iconOnly ? label : undefined}
      aria-pressed={on === undefined ? undefined : on}
      {...rest}
      {...handlers}
    >
      {icon && <Icon name={icon} size={iconSize[variant]} stroke={variant === 'primario' ? 2 : 1.8} />}
      {!iconOnly && <span>{label}</span>}
    </button>
  )
}
