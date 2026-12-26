import type { ReactNode } from 'react'

function Svg({ size = 26, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export function CloseIcon() {
  return <Svg size={24}><path d="M6 6l12 12M18 6L6 18" /></Svg>
}

export function BackIcon() {
  return <Svg size={28}><path d="M15 5l-7 7 7 7" /></Svg>
}

export function RemoteIcon() {
  return (
    <Svg>
      <rect x="7" y="2.5" width="10" height="19" rx="4" />
      <circle cx="12" cy="8.5" r="2" />
      <path d="M10.5 14.5h3M10.5 17.5h3" />
    </Svg>
  )
}

export function AppsIcon() {
  return (
    <Svg>
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </Svg>
  )
}

export function ChannelsIcon() {
  return <Svg><path d="M4 6h2M10 6h10M4 12h2M10 12h10M4 18h2M10 18h10" /></Svg>
}
