import { useState } from 'react'
import './layout.css'

type Props = {
  title: string
  icon?: string
  size?: 'piccola' | 'grande'
}

/** App icon; without an icon, or when it fails to load, shows the title's initial. */
export function AppIcon({ title, icon, size = 'piccola' }: Props) {
  const [failed, setFailed] = useState<string | null>(null)
  const className = `ico ico-${size}`

  if (icon && failed !== icon) {
    return <img className={className} src={icon} alt="" onError={() => setFailed(icon)} />
  }
  const initial = title.trim().charAt(0).toLocaleUpperCase('it')
  return (
    <span className={`${className} neutra`} aria-hidden="true">
      {initial}
    </span>
  )
}
