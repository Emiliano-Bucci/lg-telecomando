import type { Favorite } from '../../tv/contract'
import { Icon } from '../../ui/icons'
import { AppIcon } from '../../ui/layout/AppIcon'
import './remote.css'

type Props = {
  favorites: Favorite[]
  /** Dims and disables them while the TV is not connected. */
  disabled?: boolean
  onOpen: (favorite: Favorite) => void
  onEdit: () => void
  onAdd: () => void
}

function Picture({ favorite }: { favorite: Favorite }) {
  if (favorite.kind === 'app') return <AppIcon title={favorite.title} icon={favorite.icon ?? undefined} />
  if (favorite.kind === 'channel') return <span className="preferito-box preferito-num" aria-hidden="true">{favorite.number ?? ''}</span>
  return (
    <span className="preferito-box" aria-hidden="true">
      <Icon name="hdmi" size={28} stroke={2} />
    </span>
  )
}

/** Up to seven favorites and Modifica; with none, the box that invites to add one. */
export function Favorites({ favorites, disabled = false, onOpen, onEdit, onAdd }: Props) {
  if (favorites.length === 0) {
    return (
      <div className="vuota">
        <p>
          <b>Nessun preferito</b>
          Metti qui le app, i canali e gli ingressi che usi di più.
        </p>
        <button type="button" disabled={disabled} onClick={onAdd}>
          <Icon name="piu" size={26} stroke={2} />
          Aggiungi preferito
        </button>
      </div>
    )
  }

  return (
    <div className={`preferiti${disabled ? ' spento' : ''}`}>
      {favorites.map((favorite) => (
        <button key={`${favorite.kind}:${favorite.id}`} type="button" className="preferito" disabled={disabled} onClick={() => onOpen(favorite)}>
          <Picture favorite={favorite} />
          <span className="preferito-nome">{favorite.title}</span>
        </button>
      ))}
      <button type="button" className="preferito" disabled={disabled} onClick={onEdit}>
        <span className="preferito-box" aria-hidden="true">
          <Icon name="matita" size={28} stroke={2} />
        </span>
        <span className="preferito-nome">Modifica</span>
      </button>
    </div>
  )
}
