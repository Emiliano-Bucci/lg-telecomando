import './feedback.css'

type Props = {
  /** Accessible text, e.g. "Caricamento delle app". */
  label?: string
  size?: number
}

/** Waiting indicator; the animation stops with prefers-reduced-motion. */
export function Spinner({ label = 'Caricamento', size = 32 }: Props) {
  return (
    <span className="attesa" role="status" aria-label={label}>
      <svg
        className="gira"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M12 3a9 9 0 1 1-9 9" />
      </svg>
    </span>
  )
}
