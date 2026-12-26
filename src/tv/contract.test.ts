import { describe, expect, test } from 'vitest'
import commands from '../../contract/commands.json'
import events from '../../contract/events.json'
import types from '../../contract/types.json'
import {
  isAudioState,
  isChannel,
  isConnectionState,
  isFavorite,
  isKey,
  isTvApp,
  isTvError,
  isTvInfo,
  isTvInput,
} from './contract'

type Guard = (value: unknown) => boolean

const guards: Record<string, Guard> = {
  ConnectionState: isConnectionState,
  TvInfo: isTvInfo,
  TvApp: isTvApp,
  Channel: isChannel,
  TvInput: isTvInput,
  AudioState: isAudioState,
  Favorite: isFavorite,
  TvError: isTvError,
  Key: isKey,
}

const listOf = (guard: Guard): Guard => (value) => Array.isArray(value) && value.every(guard)
const orNull = (guard: Guard): Guard => (value) => value === null || guard(value)
const isNull: Guard = (value) => value === null

const responses: Record<string, Guard> = {
  discover: listOf(isTvInfo),
  pairWith: isTvInfo,
  info: orNull(isTvInfo),
  listApps: listOf(isTvApp),
  listChannels: listOf(isChannel),
  listInputs: listOf(isTvInput),
  loadFavorites: orNull(listOf(isFavorite)),
  textFocus: (value: unknown) => value === null || typeof value === 'boolean',
}

const methods = [
  'discover', 'pairWith', 'cancelPairing', 'forget', 'key', 'volumeUp', 'volumeDown', 'setMute',
  'channelUp', 'channelDown', 'listApps', 'launchApp', 'listChannels', 'openChannel', 'listInputs',
  'switchInput', 'typeText', 'deleteText', 'submitText', 'textFocus', 'powerOff', 'powerOn', 'cancelWake', 'info', 'loadFavorites', 'saveFavorites', 'resume',
]

const examples = types as Record<string, unknown[]>
const tvInfo = examples.TvInfo[0] as Record<string, unknown>
const tvApp = examples.TvApp[0] as Record<string, unknown>
const channel = examples.Channel[0] as Record<string, unknown>
const tvInput = examples.TvInput[0] as Record<string, unknown>
const audio = examples.AudioState[0] as Record<string, unknown>
const favorite = examples.Favorite[0] as Record<string, unknown>
const tvError = examples.TvError[0] as Record<string, unknown>

describe('contratto', () => {
  test('contratto: i file di esempio sono validi', () => {
    expect(Object.keys(examples).sort()).toEqual(Object.keys(guards).sort())
    for (const [name, list] of Object.entries(examples)) {
      expect(list.length, name).toBeGreaterThan(0)
      for (const value of list) expect(guards[name](value), `${name}: ${JSON.stringify(value)}`).toBe(true)
    }

    const entries = commands as Record<string, { command: unknown; args: unknown; response: unknown }>
    expect(Object.keys(entries).sort()).toEqual([...methods].sort())
    for (const [method, entry] of Object.entries(entries)) {
      expect(typeof entry.command, method).toBe('string')
      expect(typeof entry.args, method).toBe('object')
      const guard = responses[method] ?? isNull
      expect(guard(entry.response), `${method}: ${JSON.stringify(entry.response)}`).toBe(true)
    }
    expect(isKey(entries.key.args && (entries.key.args as { key: unknown }).key)).toBe(true)
    expect(listOf(isFavorite)((entries.saveFavorites.args as { favorites: unknown }).favorites)).toBe(true)

    expect(typeof events.state.event).toBe('string')
    expect(typeof events.audio.event).toBe('string')
    expect(isConnectionState(events.state.payload)).toBe(true)
    expect(isAudioState(events.audio.payload)).toBe(true)
  })

  test('contratto: rifiuta i valori sbagliati', () => {
    // stati e tasti sconosciuti
    expect(isConnectionState('sleeping')).toBe(false)
    expect(isConnectionState('CONNECTED')).toBe(false)
    expect(isConnectionState(3)).toBe(false)
    expect(isKey('POWER')).toBe(false)
    expect(isKey('10')).toBe(false)
    expect(isKey(1)).toBe(false)

    // valori che non sono oggetti
    for (const guard of [isTvInfo, isTvApp, isChannel, isTvInput, isAudioState, isFavorite, isTvError]) {
      expect(guard(null)).toBe(false)
      expect(guard('ciao')).toBe(false)
      expect(guard([])).toBe(false)
    }

    // campi del tipo sbagliato o mancanti
    expect(isTvInfo({ ...tvInfo, wakeProven: 'yes' })).toBe(false)
    expect(isTvInfo({ ...tvInfo, address: 42 })).toBe(false)
    expect(isTvInfo({ ...tvInfo, name: undefined })).toBe(false)
    expect(isTvApp({ ...tvApp, title: 7 })).toBe(false)
    expect(isTvApp({ ...tvApp, icon: 'https://tv.local/netflix.png' })).toBe(false)
    expect(isChannel({ ...channel, number: 1 })).toBe(false)
    expect(isChannel({ ...channel, name: null })).toBe(false)
    expect(isTvInput({ ...tvInput, active: 'true' })).toBe(false)
    expect(isTvInput({ ...tvInput, label: undefined })).toBe(false)
    expect(isAudioState({ ...audio, volume: '12' })).toBe(false)
    expect(isAudioState({ ...audio, muted: 0 })).toBe(false)
    expect(isFavorite({ ...favorite, kind: 'show' })).toBe(false)
    expect(isFavorite({ ...favorite, id: 3 })).toBe(false)
    expect(isFavorite({ ...favorite, icon: 'https://tv.local/netflix.png' })).toBe(false)
    expect(isTvError({ ...tvError, message: undefined })).toBe(false)
    expect(isTvError({ ...tvError, code: 500 })).toBe(false)

    // gli esempi validi restano validi
    expect(isTvInfo(tvInfo)).toBe(true)
    expect(isFavorite(favorite)).toBe(true)
  })
})
