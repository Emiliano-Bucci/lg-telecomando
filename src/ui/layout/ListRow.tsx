import type { ReactNode } from 'react'
import './layout.css'

type Props = {
  title: string
  subtitle?: string
  /** Leading element, usually an AppIcon. */
  leading?: ReactNode
  /** Trailing element (state, time, chevron). */
  trailing?: ReactNode
  onClick?: () => void
  disabled?: boolean
}

/** List row: a button when it has an action, a plain block otherwise. */
export function ListRow({ title, subtitle, leading, trailing, onClick, disabled }: Props) {
  const content = (
    <>
      {leading}
      <span className="riga-testo">
        <b>{title}</b>
        {subtitle && <small>{subtitle}</small>}
      </span>
      {trailing}
    </>
  )
  if (onClick) {
    return (
      <button type="button" className="riga" onClick={onClick} disabled={disabled}>
        {content}
      </button>
    )
  }
  return <div className="riga">{content}</div>
}
