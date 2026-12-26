import type { Favorite } from '../tv/contract'
import { useBackLayer } from '../navigation'
import { MAX_FAVORITES, isFavorite } from '../favorites/rules'
import { Icon, type IconName } from '../ui/icons'
import { ListRow } from '../ui/layout/ListRow'
import { Sheet } from '../ui/layout/Sheet'
import './shared.css'

type Props = {
  item: Favorite
  favorites: readonly Favorite[]
  onAdd: (item: Favorite) => void
  onRemove: (item: Favorite) => void
  /** Offered instead of Add when every favorite place is taken. */
  onEditFavorites: () => void
  /** Opens the item on the TV; the caller shows its own error if it fails. */
  onOpen: (item: Favorite) => Promise<void> | void
  onClose: () => void
}

const OPEN_ICON: Record<Favorite['kind'], IconName> = { app: 'app', channel: 'tvi', input: 'hdmi' }

/** Sheet title: channels carry their number, as in "5, Canale 5". */
export function itemTitle(item: Favorite): string {
  return item.kind === 'channel' && item.number ? `${item.number}, ${item.title}` : item.title
}

function Voice({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return <ListRow leading={<Icon name={icon} size={28} />} title={label} onClick={onClick} />
}

/** Long-press sheet of an app or a channel: add to or remove from favorites, open on the TV. */
export function ItemSheet({ item, favorites, onAdd, onRemove, onEditFavorites, onOpen, onClose }: Props) {
  const already = isFavorite(favorites, item)
  const full = favorites.length >= MAX_FAVORITES
  useBackLayer(true, onClose)

  function open() {
    // Closes once the TV has answered, either way: a failure is reported by the caller.
    Promise.resolve()
      .then(() => onOpen(item))
      .then(onClose, onClose)
  }

  return (
    <Sheet title={itemTitle(item)} onClose={onClose}>
      {already ? (
        <Voice icon="stella" label="Togli dai preferiti" onClick={() => onRemove(item)} />
      ) : full ? (
        <Voice icon="matita" label="Modifica preferiti" onClick={onEditFavorites} />
      ) : (
        <Voice icon="stella" label="Aggiungi ai preferiti" onClick={() => onAdd(item)} />
      )}
      <Voice icon={OPEN_ICON[item.kind]} label="Apri sulla TV" onClick={open} />
    </Sheet>
  )
}
