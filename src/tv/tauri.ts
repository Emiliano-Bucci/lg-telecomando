// TvApi backed by the Tauri commands and events of the Rust side. Command
// names, argument names and event names are fixed by `contract/`.

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { isTvError } from './contract'
import type { AudioState, ConnectionState, Favorite, Key, TvApi, TvError, Unsubscribe } from './contract'

export const STATE_EVENT = 'tv-state'
export const AUDIO_EVENT = 'tv-audio'

/** Answer of the `current` command. */
type Current = { state: ConnectionState; audio: AudioState | null }

/** Turns anything a command rejects with into a `TvError`. */
export function toTvError(reason: unknown): TvError {
  if (isTvError(reason)) return { code: reason.code, message: reason.message }
  let message = ''
  if (typeof reason === 'string') message = reason
  else if (reason instanceof Error) message = reason.message
  else if (reason !== undefined && reason !== null) {
    try {
      message = JSON.stringify(reason) ?? ''
    } catch {
      message = String(reason)
    }
  }
  return { code: 'ipc', message: message.length > 0 ? message : 'Errore di comunicazione con la TV.' }
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args)
  } catch (reason) {
    throw toTvError(reason)
  }
}

/** Listens to `event`; the returned function stops it even before `listen` resolves. */
function on<T>(event: string, handler: (payload: T) => void, onReady: () => void): Unsubscribe {
  let active = true
  let unlisten: UnlistenFn | null = null
  listen<T>(event, (message) => {
    if (active) handler(message.payload)
  }).then(
    (fn) => {
      if (active) {
        unlisten = fn
        onReady()
      } else fn()
    },
    () => {
      // Without the event bridge there is nothing to unsubscribe from.
    },
  )
  return () => {
    if (!active) return
    active = false
    unlisten?.()
    unlisten = null
  }
}

export function createTauriTv(): TvApi {
  return {
    discover: () => call('discover'),
    pairWith: (address: string, name?: string) =>
      call('pair_with', name === undefined ? { address } : { address, name }),
    cancelPairing: () => call('cancel_pairing'),
    forget: () => call('forget'),
    key: (key: Key) => call('key', { key }),
    volumeUp: () => call('volume_up'),
    volumeDown: () => call('volume_down'),
    setMute: (muted: boolean) => call('set_mute', { muted }),
    channelUp: () => call('channel_up'),
    channelDown: () => call('channel_down'),
    listApps: () => call('list_apps'),
    launchApp: (id: string) => call('launch_app', { id }),
    listChannels: () => call('list_channels'),
    openChannel: (id: string) => call('open_channel', { id }),
    listInputs: () => call('list_inputs'),
    switchInput: (id: string) => call('switch_input', { id }),
    typeText: (text: string) => call('type_text', { text }),
    deleteText: (count: number) => call('delete_text', { count }),
    submitText: () => call('submit_text'),
    textFocus: () => call('text_focus'),
    powerOff: () => call('power_off'),
    powerOn: () => call('power_on'),
    cancelWake: () => call('cancel_wake'),
    info: () => call('info'),
    loadFavorites: () => call('load_favorites'),
    saveFavorites: (favorites: Favorite[]) => call('save_favorites', { favorites }),
    resume: () => call('resume'),
    subscribe(onState: (state: ConnectionState) => void, onAudio: (audio: AudioState) => void): Unsubscribe {
      // Rust connects before the page loads, and with no saved TV it sends no
      // event at all: once listening, ask for the current state. An event that
      // arrives in the meantime is newer than the answer.
      let active = true
      let gotState = false
      let gotAudio = false
      let listening = 0
      const onReady = () => {
        if (++listening < 2) return
        call<Current | null>('current').then(
          (now) => {
            if (!active || !now) return
            if (!gotState) onState(now.state)
            if (!gotAudio && now.audio) onAudio(now.audio)
          },
          () => undefined,
        )
      }
      const stopState = on<ConnectionState>(
        STATE_EVENT,
        (state) => {
          gotState = true
          onState(state)
        },
        onReady,
      )
      const stopAudio = on<AudioState>(
        AUDIO_EVENT,
        (audio) => {
          gotAudio = true
          onAudio(audio)
        },
        onReady,
      )
      return () => {
        active = false
        stopState()
        stopAudio()
      }
    },
  }
}
