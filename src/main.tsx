import '@fontsource-variable/geist'
import './tokens.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { createTv } from './tv/index'

const root = createRoot(document.getElementById('root')!)
const page = import.meta.env.MODE === 'simulata' ? new URLSearchParams(location.search).get('pagina') : null

if (import.meta.env.MODE === 'simulata' && page) {
  // Isolated pages for browser tests. This branch is removed from the production build.
  const { loadPage } = await import('./dev/pages')
  const Page = await loadPage(page)
  root.render(<StrictMode><Page /></StrictMode>)
} else {
  const tv = await createTv()
  root.render(<StrictMode><App tv={tv} /></StrictMode>)
}
