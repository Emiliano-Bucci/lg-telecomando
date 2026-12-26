import { useMemo, useState } from 'react'
import { FavoritesEditor, type FavoritesTv } from '../../screens/favorites/FavoritesEditor'
import { isFavorite, type Favorite } from '../../tv/contract'
import { FAKE_APPS, createFakeTv } from '../../tv/fake'

const app = (title: string): Favorite => {
  const found = FAKE_APPS.find((a) => a.title === title)!
  return { kind: 'app', id: found.id, title: found.title, number: null, icon: found.icon }
}

/** The six favorites of the `preferiti-modifica` artboard. */
const FAVORITES: Favorite[] = [
  ...['Netflix', 'Disney+', 'Prime Video', 'DAZN', 'YouTube'].map(app),
  { kind: 'input', id: 'HDMI_1', title: 'HDMI 1', number: null, icon: null },
]

/** The simulated TV forgets everything on reload: the saved list lives in the browser too. */
const STORAGE_KEY = 'lg-telecomando:dev:preferiti'

function stored(): Favorite[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (Array.isArray(value) && value.every(isFavorite)) return value
  } catch {
    // A broken value falls back to the artboard favorites.
  }
  return FAVORITES
}

/** Isolated favorites editor on the simulated TV, opened at `/?pagina=preferiti`. */
export default function Preferiti() {
  const initial = useMemo(stored, [])
  const tv = useMemo<FavoritesTv>(() => {
    const fake = createFakeTv({ paired: true, favorites: initial })
    return {
      listApps: fake.listApps,
      listChannels: fake.listChannels,
      listInputs: fake.listInputs,
      saveFavorites: (list) =>
        fake.saveFavorites(list).then(() => {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
        }),
    }
  }, [initial])
  const [closed, setClosed] = useState(false)
  const [favorites, setFavorites] = useState(initial)

  if (closed) {
    return (
      <main style={{ padding: 20 }}>
        <button type="button" onClick={() => setClosed(false)}>
          Modifica preferiti
        </button>
      </main>
    )
  }

  return (
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <FavoritesEditor tv={tv} favorites={favorites} onChange={setFavorites} onClose={() => setClosed(true)} />
    </div>
  )
}
