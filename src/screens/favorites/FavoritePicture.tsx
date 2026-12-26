import type { Favorite } from '../../tv/contract'
import { Icon } from '../../ui/icons'
import { AppIcon } from '../../ui/layout/AppIcon'

/** Stable identity of a favorite: the same id can exist for different kinds. */
export const favoriteKey = (favorite: Pick<Favorite, 'kind' | 'id'>): string => `${favorite.kind}:${favorite.id}`

/** Small picture of a list row: app icon, channel number or the HDMI symbol. */
export function FavoritePicture({ favorite }: { favorite: Favorite }) {
  if (favorite.kind === 'app') return <AppIcon title={favorite.title} icon={favorite.icon ?? undefined} />
  if (favorite.kind === 'channel') {
    return (
      <span className="ico-num" aria-hidden="true">
        {favorite.number ?? ''}
      </span>
    )
  }
  return (
    <span className="ico-hdmi" aria-hidden="true">
      <Icon name="hdmi" size={28} stroke={2} />
    </span>
  )
}
