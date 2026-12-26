import { describe, expect, test } from 'vitest'
import type { Favorite, TvApp, TvInput } from '../tv/contract'
import { FAKE_APPS, FAKE_INPUTS } from '../tv/fake'
import { MAX_FAVORITES, addFavorite, initialFavorites, moveFavorite, resolveFavorites } from './rules'

const app = (id: string, title: string): TvApp => ({ id, title, icon: `data:image/png;base64,${id}` })

const input = (id: string, label: string): TvInput => ({ id, label, device: null, active: false })

const appFavorite = (id: string, title: string): Favorite => ({
  kind: 'app',
  id,
  title,
  number: null,
  icon: null,
})

const channelFavorite = (id: string, number: string, title: string): Favorite => ({
  kind: 'channel',
  id,
  title,
  number,
  icon: null,
})

const seven = (): Favorite[] => [
  appFavorite('netflix', 'Netflix'),
  appFavorite('dazn', 'DAZN'),
  appFavorite('youtube', 'YouTube'),
  channelFavorite('1_7_1_0_0_0', '1', 'Rai 1'),
  channelFavorite('1_7_5_0_0_0', '5', 'Canale 5'),
  channelFavorite('1_7_7_0_0_0', '7', 'La7'),
  { kind: 'input', id: 'HDMI_1', title: 'HDMI 1', number: null, icon: null },
]

describe('preferiti iniziali', () => {
  test('preferiti iniziali: ordine e id letti dalla tv', () => {
    // Titoli scritti in modo diverso dal solito e id inventati: gli id devono
    // arrivare dagli elenchi della TV, riconoscendo le app dal titolo.
    const apps = [
      app('com.webos.app.browser', 'Browser web'),
      app('tv.youtube.x', 'You Tube'),
      app('tv.dazn.x', 'dazn'),
      app('tv.prime.x', 'Amazon Prime Video'),
      app('tv.raiplay.x', 'Rai Play'),
      app('tv.disney.x', 'Disney Plus'),
      app('tv.netflix.x', 'NETFLIX'),
      app('spotify-beehive', 'Spotify'),
    ]
    const inputs = [input('HDMI_2', 'HDMI 2'), input('HDMI_1', 'HDMI 1'), input('HDMI_3', 'HDMI 3')]

    const favorites = initialFavorites(apps, inputs)

    expect(favorites.map((f) => [f.kind, f.id])).toEqual([
      ['app', 'tv.netflix.x'],
      ['app', 'tv.disney.x'],
      ['app', 'tv.prime.x'],
      ['app', 'tv.dazn.x'],
      ['app', 'tv.youtube.x'],
      ['app', 'tv.raiplay.x'],
      ['input', 'HDMI_1'],
    ])
    expect(favorites[1]).toEqual({
      kind: 'app',
      id: 'tv.disney.x',
      title: 'Disney Plus',
      number: null,
      icon: 'data:image/png;base64,tv.disney.x',
    })
    expect(favorites[6]).toEqual({ kind: 'input', id: 'HDMI_1', title: 'HDMI 1', number: null, icon: null })
  })

  test('preferiti iniziali: con gli elenchi della tv finta', () => {
    const favorites = initialFavorites(FAKE_APPS, FAKE_INPUTS)

    expect(favorites.map((f) => f.id)).toEqual([
      'netflix',
      'com.disney.disneyplus-prod',
      'amazon',
      'dazn',
      'youtube.leanback.v4',
      'it.rai.raiplay',
      'HDMI_1',
    ])
    expect(resolveFavorites(null, FAKE_APPS, FAKE_INPUTS)).toEqual(favorites)
  })

  test('preferiti iniziali: salta le app assenti', () => {
    const apps = [
      app('netflix', 'Netflix'),
      app('disney', 'Disney+'),
      app('amazon', 'Prime Video'),
      app('youtube', 'YouTube'),
      app('spotify', 'Spotify'),
    ]
    const inputs = [input('HDMI_1', 'HDMI 1'), input('HDMI_2', 'HDMI 2')]

    const favorites = initialFavorites(apps, inputs)

    expect(favorites).toHaveLength(5)
    expect(favorites.every((f) => f !== null && f !== undefined)).toBe(true)
    expect(favorites.map((f) => f.id)).toEqual(['netflix', 'disney', 'amazon', 'youtube', 'HDMI_1'])
    expect(resolveFavorites(null, apps, inputs).map((f) => f.id)).toEqual([
      'netflix',
      'disney',
      'amazon',
      'youtube',
      'HDMI_1',
    ])
  })
})

describe('preferiti', () => {
  test('preferiti: un elenco vuoto resta vuoto', () => {
    expect(resolveFavorites([], FAKE_APPS, FAKE_INPUTS)).toEqual([])
    // Un elenco salvato non vuoto resta quello salvato, non quello iniziale.
    const saved = [channelFavorite('1_7_7_0_0_0', '7', 'La7')]
    expect(resolveFavorites(saved, FAKE_APPS, FAKE_INPUTS)).toEqual(saved)
  })

  test('preferiti: al massimo sette', () => {
    expect(MAX_FAVORITES).toBe(7)

    const full = seven()
    const extra = appFavorite('spotify-beehive', 'Spotify')
    const afterFull = addFavorite(full, extra)
    expect(afterFull).toHaveLength(7)
    expect(afterFull).toEqual(seven())
    expect(full).toEqual(seven())

    const six = seven().slice(0, 6)
    const afterSix = addFavorite(six, extra)
    expect(afterSix).toEqual([...seven().slice(0, 6), extra])
    expect(six).toHaveLength(6)
  })

  test('preferiti: niente doppioni', () => {
    const list = [appFavorite('netflix', 'Netflix'), channelFavorite('1_7_1_0_0_0', '1', 'Rai 1')]

    expect(addFavorite(list, appFavorite('netflix', 'Netflix'))).toEqual(list)
    expect(addFavorite(list, channelFavorite('1_7_1_0_0_0', '1', 'Rai 1'))).toEqual(list)
    expect(list).toHaveLength(2)

    const added = addFavorite(list, appFavorite('dazn', 'DAZN'))
    expect(added.map((f) => f.id)).toEqual(['netflix', '1_7_1_0_0_0', 'dazn'])
  })

  test('preferiti: riordino', () => {
    const list = seven()

    const moved = moveFavorite(list, 0, 3)
    expect(moved.map((f) => f.id)).toEqual([
      'dazn',
      'youtube',
      '1_7_1_0_0_0',
      'netflix',
      '1_7_5_0_0_0',
      '1_7_7_0_0_0',
      'HDMI_1',
    ])
    expect(moved).toHaveLength(list.length)
    // Gli elementi restano identici: cambia solo la posizione.
    expect([...moved].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      [...seven()].sort((a, b) => a.id.localeCompare(b.id)),
    )
    expect(list).toEqual(seven())

    const back = moveFavorite(list, 6, 1)
    expect(back.map((f) => f.id)).toEqual([
      'netflix',
      'HDMI_1',
      'dazn',
      'youtube',
      '1_7_1_0_0_0',
      '1_7_5_0_0_0',
      '1_7_7_0_0_0',
    ])
  })
})
