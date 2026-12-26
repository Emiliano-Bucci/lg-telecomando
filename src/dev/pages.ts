import type { ComponentType } from 'react'

const pages = import.meta.glob<{ default: ComponentType }>('./pages/*.tsx')

/** Opens `src/dev/pages/<name>.tsx` at `/?pagina=<name>`, only in the "simulata" build. */
export async function loadPage(name: string): Promise<ComponentType> {
  const load = pages[`./pages/${name}.tsx`]
  if (!load) throw new Error(`No dev page named "${name}"`)
  return (await load()).default
}
