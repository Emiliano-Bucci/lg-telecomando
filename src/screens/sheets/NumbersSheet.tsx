import type { Key, TvApi } from '../../tv/contract'
import { Icon } from '../../ui/icons'
import { Sheet } from '../../ui/layout/Sheet'
import './sheets.css'

type Props = {
  tv: Pick<TvApi, 'key'>
  onClose: () => void
  /** Opens the Canali tab. */
  onOpenChannels: () => void
}

const DIGITS: Key[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9']

/** Number pad over the remote: every digit is sent right away and the sheet stays open. */
export function NumbersSheet({ tv, onClose, onOpenChannels }: Props) {
  function send(key: Key) {
    // A lost digit is not worth a notice: the user sees the TV and taps again.
    tv.key(key).catch(() => undefined)
  }

  function openChannels() {
    onClose()
    onOpenChannels()
  }

  return (
    <Sheet title="Numeri" onClose={onClose}>
      <div className="tast">
        {DIGITS.map((digit) => (
          <button key={digit} type="button" onClick={() => send(digit)}>
            {digit}
          </button>
        ))}
        <button type="button" className="t" onClick={openChannels}>
          <Icon name="canali" size={28} />
          Canali
        </button>
        <button type="button" onClick={() => send('0')}>
          0
        </button>
        <button type="button" className="oro" onClick={() => send('ENTER')}>
          OK
        </button>
      </div>
    </Sheet>
  )
}
