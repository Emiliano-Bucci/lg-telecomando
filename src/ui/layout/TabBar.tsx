import type { ReactNode } from 'react'
import { AppsIcon, ChannelsIcon, RemoteIcon } from './icons'
import './layout.css'

export type Tab = 'remote' | 'apps' | 'channels'

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'remote', label: 'Telecomando', icon: <RemoteIcon /> },
  { id: 'apps', label: 'App', icon: <AppsIcon /> },
  { id: 'channels', label: 'Canali', icon: <ChannelsIcon /> },
]

type Props = {
  current: Tab
  onSelect: (tab: Tab) => void
}

/** Bottom navigation: the current tab is marked with aria-current="page". */
export function TabBar({ current, onSelect }: Props) {
  return (
    <nav className="nav" aria-label="Sezioni">
      {TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          className={tab.id === current ? 'qui' : undefined}
          aria-current={tab.id === current ? 'page' : undefined}
          onClick={() => onSelect(tab.id)}
        >
          {tab.icon}
          {tab.label}
        </button>
      ))}
    </nav>
  )
}
