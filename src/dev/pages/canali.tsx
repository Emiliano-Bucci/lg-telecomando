import { useMemo, useState } from 'react'
import { ChannelsScreen } from '../../screens/channels/ChannelsScreen'
import { addFavorite, removeFavorite } from '../../favorites/rules'
import type { Channel, Favorite } from '../../tv/contract'
import { FAKE_CHANNELS, createFakeTv } from '../../tv/fake'
import { TabBar, type Tab } from '../../ui/layout/TabBar'

/** `&canali=<n>` asks for n channels numbered 1 to n; without it, the artboard channels. */
function channelsFromUrl(): Channel[] {
  const count = Number(new URLSearchParams(location.search).get('canali'))
  if (!Number.isInteger(count) || count <= 0) return FAKE_CHANNELS
  return Array.from({ length: count }, (_, i) => {
    const number = String(i + 1)
    return { id: `1_7_${number}_0_0_0`, number, name: `Canale ${number}` }
  })
}

/** Isolated Channels tab on the simulated TV, opened at `/?pagina=canali`. */
export default function Canali() {
  const tv = useMemo(() => createFakeTv({ paired: true, channels: channelsFromUrl() }), [])
  const [favorites, setFavorites] = useState<Favorite[]>([])
  const [tab, setTab] = useState<Tab>('channels')

  return (
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <ChannelsScreen
        tv={tv}
        favorites={favorites}
        onAddFavorite={(item) => setFavorites((list) => addFavorite(list, item))}
        onRemoveFavorite={(item) => setFavorites((list) => removeFavorite(list, item))}
        onEditFavorites={() => undefined}
      />
      <TabBar current={tab} onSelect={setTab} />
    </div>
  )
}
