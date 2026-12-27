import { useCallback, useEffect, useRef, useState } from 'react'
import { addFavorite, initialFavorites, removeFavorite } from './favorites/rules'
import { useNavigation } from './navigation'
import { AppsScreen } from './screens/apps/AppsScreen'
import { ChannelsScreen } from './screens/channels/ChannelsScreen'
import { AddFavorite } from './screens/favorites/AddFavorite'
import { FavoritesEditor } from './screens/favorites/FavoritesEditor'
import './screens/favorites/favorites.css'
import { PairingScreen } from './screens/pairing/PairingScreen'
import { RemoteScreen } from './screens/remote/RemoteScreen'
import { InputsSheet } from './screens/sheets/InputsSheet'
import { KeyboardSheet } from './screens/sheets/KeyboardSheet'
import { NumbersSheet } from './screens/sheets/NumbersSheet'
import { StatusScreen } from './screens/status/StatusScreen'
import { TvInfoScreen } from './screens/tv-info/TvInfoScreen'
import type { AudioState, ConnectionState, Favorite, TvApi, TvInfo } from './tv/contract'
import { SheetPresence } from './ui/layout/SheetPresence'
import { TabBar } from './ui/layout/TabBar'
import './app.css'

type Props = {
  tv: TvApi
}

const NO_AUDIO: AudioState = { volume: null, muted: false }

/** Shown until the TV reports its name. */
const DEFAULT_NAME = 'TV LG'

/** The whole app: pairing, the status screens, the three tabs, their pages and sheets. */
export function App({ tv }: Props) {
  const [state, setState] = useState<ConnectionState | null>(null)
  const [audio, setAudio] = useState<AudioState>(NO_AUDIO)
  /** No TV paired (or it was forgotten): the pairing until a TV accepts. */
  const [pairing, setPairing] = useState(false)
  const [tvName, setTvName] = useState<string | null>(null)
  /** `null` until read from the TV side. */
  const [favorites, setFavoritesState] = useState<Favorite[] | null>(null)
  const navigation = useNavigation()
  const { nav } = navigation

  const alive = useRef(true)
  const favoritesRef = useRef<Favorite[] | null>(null)
  const loadingFavorites = useRef(false)
  const askingInfo = useRef(false)
  const nameRef = useRef<string | null>(null)
  /** Bumped when the TV is forgotten: answers about the old one are ignored. */
  const generation = useRef(0)
  const showPairingRef = useRef(false)
  const resetRef = useRef(navigation.reset)
  resetRef.current = navigation.reset

  const setFavorites = useCallback((next: Favorite[] | null) => {
    favoritesRef.current = next
    setFavoritesState(next)
  }, [])

  const setName = useCallback((name: string | null) => {
    nameRef.current = name
    setTvName(name)
  }, [])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  /** Back to the first run: nothing paired, nothing known about the old TV. */
  const forgetTv = useCallback(() => {
    generation.current++
    loadingFavorites.current = false
    askingInfo.current = false
    setPairing(true)
    setName(null)
    setFavorites(null)
    resetRef.current()
  }, [setFavorites, setName])

  useEffect(
    () =>
      tv.subscribe(
        (next) => {
          setState(next)
          if (next === 'unpaired') forgetTv()
          else if (next === 'connected') setPairing(false)
        },
        (next) => setAudio(next),
      ),
    [tv, forgetTv],
  )

  /** Reads the saved favorites; never saved, saves the initial ones from the apps and inputs of the TV. */
  const loadFavorites = useCallback(async () => {
    if (loadingFavorites.current || favoritesRef.current !== null) return
    loadingFavorites.current = true
    const id = generation.current
    const current = () => alive.current && id === generation.current
    try {
      const saved = await tv.loadFavorites()
      if (!current()) return
      if (saved !== null) {
        setFavorites(saved)
        return
      }
      const [apps, inputs] = await Promise.all([tv.listApps(), tv.listInputs()])
      // Without apps the TV has not really answered: next connection reads again.
      if (!current() || apps.length === 0) return
      const initial = initialFavorites(apps, inputs)
      await tv.saveFavorites(initial)
      if (current()) setFavorites(initial)
    } catch {
      // Nothing saved: the next connection tries again.
    } finally {
      if (id === generation.current) loadingFavorites.current = false
    }
  }, [tv, setFavorites])

  const askName = useCallback(() => {
    if (askingInfo.current || nameRef.current !== null) return
    askingInfo.current = true
    const id = generation.current
    tv.info().then(
      (info) => {
        if (!alive.current || id !== generation.current) return
        askingInfo.current = false
        if (info) setName(info.name)
      },
      () => {
        if (id === generation.current) askingInfo.current = false
      },
    )
  }, [tv, setName])

  const showPairing = nav.page === 'search' || pairing || state === 'unpaired'
  showPairingRef.current = showPairing

  useEffect(() => {
    if (state === null || showPairing) return
    askName()
    if (state === 'connected') void loadFavorites()
  }, [state, showPairing, askName, loadFavorites])

  // Back in the foreground: the TV side checks the connection once.
  useEffect(() => {
    function onVisibility() {
      if (document.visibilityState !== 'visible' || showPairingRef.current) return
      tv.resume().catch(() => undefined)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [tv])

  /** Shows a change made by the user and saves it; if the TV refuses, the list before comes back. */
  const changeFavorites = useCallback(
    (next: Favorite[]) => {
      const before = favoritesRef.current
      setFavorites(next)
      tv.saveFavorites(next).catch(() => {
        if (alive.current && favoritesRef.current === next) setFavorites(before)
      })
    },
    [tv, setFavorites],
  )

  function paired(info: TvInfo) {
    setPairing(false)
    setName(info.name)
    if (navigation.nav.page === 'search') navigation.close()
  }

  const list = favorites ?? []
  const name = tvName ?? DEFAULT_NAME
  const openTvInfo = () => navigation.openPage('tv-info')
  const editFavorites = () => navigation.openPage('favorites')

  let content
  if (state === null) {
    content = null
  } else if (showPairing) {
    content = <PairingScreen key="pairing" tv={tv} state={state} onPaired={paired} />
  } else if (nav.page === 'favorites') {
    content = <FavoritesEditor tv={tv} favorites={list} onChange={setFavorites} onClose={navigation.close} />
  } else if (nav.page === 'add-favorite') {
    content = (
      <div className="preferiti-schermo">
        <AddFavorite
          tv={tv}
          favorites={list}
          onAdd={(item) => changeFavorites(addFavorite(favoritesRef.current ?? [], item))}
          onBack={navigation.close}
        />
      </div>
    )
  } else if (nav.page === 'tv-info') {
    content = <TvInfoScreen tv={tv} state={state} onBack={navigation.close} onForgotten={forgetTv} />
  } else if (state !== 'connected' && state !== 'reconnecting') {
    content = (
      <StatusScreen
        tv={tv}
        tvName={name}
        state={state}
        onOpenTvInfo={openTvInfo}
        onSearch={() => navigation.openPage('search')}
      />
    )
  } else {
    let tab
    if (nav.tab === 'apps') {
      tab = <AppsScreen tv={tv} favorites={list} onFavoritesChange={changeFavorites} onEditFavorites={editFavorites} />
    } else if (nav.tab === 'channels') {
      tab = (
        <ChannelsScreen
          tv={tv}
          favorites={list}
          onAddFavorite={(item) => changeFavorites(addFavorite(favoritesRef.current ?? [], item))}
          onRemoveFavorite={(item) => changeFavorites(removeFavorite(favoritesRef.current ?? [], item))}
          onEditFavorites={editFavorites}
        />
      )
    } else {
      tab = (
        <RemoteScreen
          tv={tv}
          tvName={name}
          state={state}
          audio={audio}
          favorites={list}
          onOpenNumbers={() => navigation.openSheet('numbers')}
          onOpenKeyboard={() => navigation.openSheet('keyboard')}
          onOpenInputs={() => navigation.openSheet('inputs')}
          onEditFavorites={editFavorites}
          onAddFavorite={() => navigation.openPage('add-favorite')}
          onOpenTvInfo={openTvInfo}
        />
      )
    }
    // The sheets of the remote live next to the tab, not inside it: Canali in Numeri shows the Canali
    // tab right away while the sheet finishes its exit over it. One presence per sheet: one leaves while
    // another enters.
    content = (
      <>
        {tab}
        <SheetPresence>
          {nav.sheet === 'numbers' && (
            <NumbersSheet tv={tv} onClose={navigation.close} onOpenChannels={() => navigation.selectTab('channels')} />
          )}
        </SheetPresence>
        <SheetPresence>{nav.sheet === 'keyboard' && <KeyboardSheet tv={tv} onClose={navigation.close} />}</SheetPresence>
        <SheetPresence>{nav.sheet === 'inputs' && <InputsSheet tv={tv} onClose={navigation.close} />}</SheetPresence>
        <TabBar current={nav.tab} onSelect={navigation.selectTab} />
      </>
    )
  }

  return <div className="app">{content}</div>
}
