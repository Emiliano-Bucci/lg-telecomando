import { useEffect, useMemo, useState } from 'react'
import { RemoteScreen } from '../../screens/remote/RemoteScreen'
import type { AudioState, ConnectionState, Favorite } from '../../tv/contract'
import { FAKE_APPS, FAKE_TV, createFakeTv } from '../../tv/fake'
import { TabBar, type Tab } from '../../ui/layout/TabBar'

const app = (title: string): Favorite => {
  const found = FAKE_APPS.find((a) => a.title === title)!
  return { kind: 'app', id: found.id, title: found.title, number: null, icon: found.icon }
}

/** The seven favorites of the `telecomando` artboard. */
const FAVORITES: Favorite[] = [
  ...['Netflix', 'Disney+', 'Prime Video', 'DAZN', 'YouTube', 'RaiPlay'].map(app),
  { kind: 'input', id: 'HDMI_1', title: 'HDMI 1', number: null, icon: null },
]

const noop = () => {}

/** Isolated remote screen on the simulated TV, opened at `/?pagina=telecomando`. */
export default function Telecomando() {
  const tv = useMemo(() => createFakeTv({ paired: true, audio: { volume: 14, muted: false } }), [])
  const [state, setState] = useState<ConnectionState>(tv.state)
  const [audio, setAudio] = useState<AudioState>(tv.audio)
  const [tab, setTab] = useState<Tab>('remote')

  useEffect(() => tv.subscribe(setState, setAudio), [tv])

  return (
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <RemoteScreen
        tv={tv}
        tvName={FAKE_TV.name}
        state={state}
        audio={audio}
        favorites={FAVORITES}
        onOpenNumbers={noop}
        onOpenKeyboard={noop}
        onOpenInputs={noop}
        onEditFavorites={noop}
        onAddFavorite={noop}
        onOpenTvInfo={noop}
      />
      <TabBar current={tab} onSelect={setTab} />
    </div>
  )
}
