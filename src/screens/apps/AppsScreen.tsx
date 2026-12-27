import { useCallback, useEffect, useRef, useState } from 'react'
import { addFavorite, removeFavorite } from '../../favorites/rules'
import { ItemSheet } from '../../shared/ItemSheet'
import type { Favorite, TvApi, TvApp } from '../../tv/contract'
import { Spinner } from '../../ui/feedback/Spinner'
import { Toast } from '../../ui/feedback/Toast'
import { Icon } from '../../ui/icons'
import { useLongPress } from '../../ui/keys/gestures'
import { AppIcon } from '../../ui/layout/AppIcon'
import { Header } from '../../ui/layout/Header'
import { SheetPresence } from '../../ui/layout/SheetPresence'
import './apps.css'

/** How long the notice stays on screen. */
export const NOTICE_MS = 4000

/** Placeholder tiles shown while the TV answers. */
const SKELETON_TILES = 12

type Props = {
  tv: Pick<TvApi, 'listApps' | 'launchApp'>
  favorites: Favorite[]
  onFavoritesChange: (favorites: Favorite[]) => void
  /** Offered by the long-press sheet when every favorite place is taken. */
  onEditFavorites: () => void
}

type Failure = { kind: 'read' } | { kind: 'launch'; app: TvApp }

function appFavorite(app: TvApp): Favorite {
  return { kind: 'app', id: app.id, title: app.title, number: null, icon: app.icon }
}

function AppTile({ app, onOpen, onHold }: { app: TvApp; onOpen: () => void; onHold: () => void }) {
  const press = useLongPress({ onPress: onOpen, onLongPress: onHold })
  return (
    <button type="button" className="ap" {...press}>
      <AppIcon title={app.title} icon={app.icon ?? undefined} size="grande" />
      <span className="ap-nome">{app.title}</span>
    </button>
  )
}

/** The Apps tab: the apps read from the TV; a touch opens one, a long press offers favorites. */
export function AppsScreen({ tv, favorites, onFavoritesChange, onEditFavorites }: Props) {
  const [apps, setApps] = useState<TvApp[] | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [held, setHeld] = useState<TvApp | null>(null)
  const alive = useRef(true)
  const reading = useRef(0)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const load = useCallback(() => {
    const ticket = ++reading.current
    setFailure(null)
    setApps(null)
    tv.listApps().then(
      (list) => {
        if (alive.current && ticket === reading.current) setApps(list)
      },
      () => {
        if (!alive.current || ticket !== reading.current) return
        setApps([])
        setFailure({ kind: 'read' })
      },
    )
  }, [tv])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!failure) return
    const timer = setTimeout(() => setFailure(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [failure])

  /** Opens the app on the TV; a failure shows the notice with Riprova. */
  const launch = useCallback(
    (app: TvApp): Promise<void> => {
      setFailure(null)
      return tv.launchApp(app.id).then(
        () => undefined,
        () => {
          if (alive.current) setFailure({ kind: 'launch', app })
        },
      )
    },
    [tv],
  )

  function retry() {
    if (!failure) return
    if (failure.kind === 'read') load()
    else void launch(failure.app)
  }

  const refresh =
    apps && apps.length > 0 ? (
      <button type="button" className="tondo" aria-label="Rileggi le app dalla TV" onClick={load}>
        <Icon name="aggiorna" size={26} />
      </button>
    ) : undefined

  return (
    <div className="app-scheda">
      <Header title="App" action={refresh} />
      <div className="app-corpo">
        {apps === null && (
          <>
            <p className="app-attesa">
              <Spinner label="Caricamento delle app" size={26} />
              Leggo le app dalla TV
            </p>
            <div className="app-griglia" aria-hidden="true">
              {Array.from({ length: SKELETON_TILES }, (_, i) => (
                <div key={i} className="osso" />
              ))}
            </div>
          </>
        )}
        {apps !== null && apps.length === 0 && (
          <>
            <div className="msg">
              <h3>Nessuna app dalla TV</h3>
              <p>La TV è collegata ma non ha inviato l'elenco delle app.</p>
            </div>
            <button type="button" className="app-pri" onClick={load}>
              Leggi di nuovo
            </button>
          </>
        )}
        {apps !== null && apps.length > 0 && (
          <div className="app-griglia">
            {apps.map((app) => (
              <AppTile key={app.id} app={app} onOpen={() => void launch(app)} onHold={() => setHeld(app)} />
            ))}
          </div>
        )}
      </div>
      {failure && (
        <Toast
          message={
            failure.kind === 'read'
              ? 'Non è stato possibile leggere le app.'
              : `La TV non ha aperto ${failure.app.title}.`
          }
          actionLabel="Riprova"
          onAction={retry}
        />
      )}
      <SheetPresence>
        {held && (
          <ItemSheet
            item={appFavorite(held)}
            favorites={favorites}
            onAdd={(item) => {
              onFavoritesChange(addFavorite(favorites, item))
              setHeld(null)
            }}
            onRemove={(item) => {
              onFavoritesChange(removeFavorite(favorites, item))
              setHeld(null)
            }}
            onEditFavorites={() => {
              setHeld(null)
              onEditFavorites()
            }}
            onOpen={() => launch(held)}
            onClose={() => setHeld(null)}
          />
        )}
      </SheetPresence>
    </div>
  )
}
