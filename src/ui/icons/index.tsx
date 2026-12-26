import type { ReactNode } from 'react'

/** Icon shapes copied from `design/genera.mjs` (24×24 grid, stroke drawn in `currentColor`). */
const paths = {
  su: <path d="M5 15l7-7 7 7" />,
  giu: <path d="M5 9l7 7 7-7" />,
  sx: <path d="M15 5l-7 7 7 7" />,
  dx: <path d="M9 5l7 7-7 7" />,
  piu: <path d="M12 5v14M5 12h14" />,
  meno: <path d="M5 12h14" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  ok: <path d="M5 13l4.5 4.5L19 7" />,
  ruota: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-2.8 1.17V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-2.8-1.17l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 3.300 14H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.180-2.800l-.06-.06a2 2 0 1 1 2.830-2.830l.06.06A1.65 1.65 0 0 0 10 3.200V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 2.800 1.180l.06-.06a2 2 0 1 1 2.830 2.830l-.06.06A1.65 1.65 0 0 0 20.800 10H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.510 1z" />
    </>
  ),
  power: <path d="M12 3v9M6.6 6.6a7.8 7.8 0 1 0 10.8 0" />,
  indietro: <path d="M8.5 4L3.5 9l5 5M3.5 9H15a5.5 5.5 0 0 1 0 11H9" />,
  home: <path d="M4 11l8-7 8 7v9h-5.5v-6h-5v6H4z" />,
  muto: <path d="M4 9.5v5h3.5L12 19V5L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5" />,
  hdmi: <path d="M3 8h18v5l-3 3.5H6L3 13zM7.5 11.5h9" />,
  num: <path d="M5 5h.01M12 5h.01M19 5h.01M5 12h.01M12 12h.01M19 12h.01M12 19h.01" strokeWidth="3.4" />,
  tele: (
    <>
      <rect x="7" y="2.5" width="10" height="19" rx="4" />
      <circle cx="12" cy="8.5" r="2" />
      <path d="M10.5 14.5h3M10.5 17.5h3" />
    </>
  ),
  app: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </>
  ),
  canali: <path d="M4 6h2M10 6h10M4 12h2M10 12h10M4 18h2M10 18h10" />,
  cerca: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.5 15.5L21 21" />
    </>
  ),
  matita: <path d="M4 20l1-4.5L16 4.5l3.5 3.5-11 11z" />,
  presa: <path d="M5 9h14M5 15h14" />,
  aggiorna: <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L20 9.5M20 4.5v5h-5" />,
  att: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16.3v.1" />
    </>
  ),
  tvi: (
    <>
      <rect x="3" y="4.5" width="18" height="12.5" rx="2" />
      <path d="M8.5 20.5h7" />
    </>
  ),
  stella: <path d="M12 3.5l2.6 5.4 5.900.8-4.300 4.100 1 5.900-5.200-2.800-5.200 2.800 1-5.900L3.500 9.700l5.900-.8z" />,
  web: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c5 5 5 12 0 17c-5-5-5-12 0-17" />
    </>
  ),
  foto: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <circle cx="9" cy="9.5" r="1.6" />
      <path d="M4 17l5-4.5 3 2.5 4-4 4.500 4" />
    </>
  ),
  tastiera: (
    <>
      <rect x="2.5" y="5.5" width="19" height="13" rx="3" />
      <path d="M6.500 9.500h.01M10.200 9.500h.01M13.800 9.500h.01M17.500 9.500h.01" strokeWidth="2.4" />
      <path d="M8 14.500h8" />
    </>
  ),
  canc: <path d="M8 6h12v12H8l-5-6zM11.5 9.5l5 5M16.5 9.5l-5 5" />,
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof paths

export const iconNames = Object.keys(paths) as IconName[]

type IconProps = {
  name: IconName
  /** Side in px (the design uses 24–38). */
  size?: number
  /** Stroke width on the 24×24 grid. */
  stroke?: number
  className?: string
}

/** Decorative icon: the accessible name belongs to the control that contains it. */
export function Icon({ name, size = 26, stroke = 1.8, className }: IconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{ display: 'block', flex: 'none' }}
    >
      {paths[name]}
    </svg>
  )
}
