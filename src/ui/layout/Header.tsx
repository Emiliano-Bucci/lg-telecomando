import type { ReactNode } from 'react'
import { BackIcon } from './icons'
import './layout.css'

type Props = {
  title: string
  onBack?: () => void
  /** Optional action on the right (e.g. a round button). */
  action?: ReactNode
}

/** Page header with an optional back button. */
export function Header({ title, onBack, action }: Props) {
  return (
    <header className="barra">
      {onBack && (
        <button type="button" className="tondo" aria-label="Indietro" onClick={onBack}>
          <BackIcon />
        </button>
      )}
      <h1>{title}</h1>
      {action}
    </header>
  )
}
