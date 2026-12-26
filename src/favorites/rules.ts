// Favorites rules: the initial list, the limit, no duplicates, reordering.
// Pure functions, no React.

import type { Favorite, TvApp, TvInput } from '../tv/contract'

export const MAX_FAVORITES = 7

/** Lowercase, `+` read as "plus", without spaces and signs. */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\+/g, 'plus')
    .replace(/[^\p{L}\p{N}]/gu, '')
}

/** Initial apps, in order; each one is recognised by any of its titles. */
const INITIAL_APPS: readonly (readonly string[])[] = [
  ['Netflix'],
  ['Disney+'],
  ['Prime Video', 'Amazon Prime Video'],
  ['DAZN'],
  ['YouTube'],
  ['RaiPlay'],
]

const INITIAL_INPUT = 'HDMI 1'

function appFavorite(app: TvApp): Favorite {
  return { kind: 'app', id: app.id, title: app.title, number: null, icon: app.icon }
}

function inputFavorite(input: TvInput): Favorite {
  return { kind: 'input', id: input.id, title: input.label, number: null, icon: null }
}

/** The favorites proposed when none were ever saved: the ones missing on the TV are skipped. */
export function initialFavorites(apps: readonly TvApp[], inputs: readonly TvInput[]): Favorite[] {
  const favorites: Favorite[] = []
  for (const titles of INITIAL_APPS) {
    const wanted = new Set(titles.map(normalizeTitle))
    const app = apps.find((a) => wanted.has(normalizeTitle(a.title)))
    if (app) favorites.push(appFavorite(app))
  }
  const wantedInput = normalizeTitle(INITIAL_INPUT)
  const input =
    inputs.find((i) => normalizeTitle(i.label) === wantedInput) ??
    inputs.find((i) => normalizeTitle(i.id) === wantedInput)
  if (input) favorites.push(inputFavorite(input))
  return favorites.slice(0, MAX_FAVORITES)
}

/** `null` (never saved) gives the initial favorites; a saved list, even empty, stays as it is. */
export function resolveFavorites(
  saved: Favorite[] | null,
  apps: readonly TvApp[],
  inputs: readonly TvInput[],
): Favorite[] {
  return saved === null ? initialFavorites(apps, inputs) : saved
}

export function isFavorite(list: readonly Favorite[], item: Pick<Favorite, 'kind' | 'id'>): boolean {
  return list.some((f) => f.kind === item.kind && f.id === item.id)
}

/** Adds at the end; a full list or a duplicate leaves the list unchanged. */
export function addFavorite(list: readonly Favorite[], item: Favorite): Favorite[] {
  if (list.length >= MAX_FAVORITES || isFavorite(list, item)) return [...list]
  return [...list, item]
}

export function removeFavorite(list: readonly Favorite[], item: Pick<Favorite, 'kind' | 'id'>): Favorite[] {
  return list.filter((f) => !(f.kind === item.kind && f.id === item.id))
}

/** Moves the favorite at `from` to `to`: only the order changes. */
export function moveFavorite(list: readonly Favorite[], from: number, to: number): Favorite[] {
  const next = [...list]
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}
