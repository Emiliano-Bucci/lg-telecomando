import './feedback.css'

type Props = {
  message: string
  actionLabel?: string
  onAction?: () => void
}

/** Notice above the bottom bar, announced to screen readers, with an optional action. */
export function Toast({ message, actionLabel, onAction }: Props) {
  return (
    <div className="avviso" role="alert">
      <span>{message}</span>
      {actionLabel && onAction && (
        <button type="button" onClick={onAction}>
          {actionLabel}
        </button>
      )}
    </div>
  )
}
