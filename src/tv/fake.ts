// A TV that lives in memory, with the data of the design artboards. Used by
// the tests and by the "simulata" build: it records every command, notifies
// subscribers and can be told to fail a command.

import type {
  AudioState,
  Channel,
  ConnectionState,
  Favorite,
  Key,
  TvApi,
  TvApp,
  TvError,
  TvInfo,
  TvInput,
  TvMethod,
} from './contract'

export interface FakeCall {
  method: TvMethod
  args: unknown[]
}

export interface FakeTvOptions {
  /** Whether a TV is already paired. Default: false. */
  paired?: boolean
  /** Initial state. Default: `connected` when paired, `unpaired` otherwise. */
  state?: ConnectionState
  audio?: AudioState
  tv?: TvInfo
  found?: TvInfo[]
  apps?: TvApp[]
  channels?: Channel[]
  inputs?: TvInput[]
  /** `null` means never saved. */
  favorites?: Favorite[] | null
}

export interface FakeTv extends TvApi {
  /** Every command received, in order. */
  readonly calls: readonly FakeCall[]
  readonly state: ConnectionState
  readonly audio: AudioState
  /** Text in the field open on the TV; `null` when none is open. */
  readonly field: string | null
  /** From now on `method` rejects with `error`. */
  fail(method: TvMethod, error?: TvError): void
  /** `method` works again. */
  recover(method: TvMethod): void
  /** Moves to a state and notifies subscribers, as the TV would. */
  setState(state: ConnectionState): void
  setAudio(audio: AudioState): void
  /** Opens a text field on the TV, or closes it with `null`. */
  setField(text: string | null): void
}

const icon = (letter: string, color: string): string =>
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="${color}"/>` +
      `<text x="24" y="31" font-family="sans-serif" font-size="20" font-weight="700" fill="#fff" text-anchor="middle">${letter}</text></svg>`,
  )

export const FAKE_TV: TvInfo = {
  name: 'TV salotto',
  address: '192.168.1.42',
  model: 'OLED55C24LA',
  mac: 'a8:23:fe:12:34:56',
  wakeProven: true,
}

export const FAKE_FOUND: TvInfo[] = [
  { name: 'TV salotto', address: '192.168.1.42', model: 'OLED55C24LA', mac: null, wakeProven: false },
  { name: 'LG camera', address: '192.168.1.57', model: null, mac: null, wakeProven: false },
]

export const FAKE_APPS: TvApp[] = [
  { id: 'netflix', title: 'Netflix', icon: icon('N', '#e50914') },
  { id: 'com.disney.disneyplus-prod', title: 'Disney+', icon: icon('D', '#113ccf') },
  { id: 'youtube.leanback.v4', title: 'YouTube', icon: icon('Y', '#ff0000') },
  { id: 'amazon', title: 'Prime Video', icon: icon('P', '#00a8e1') },
  { id: 'it.rai.raiplay', title: 'RaiPlay', icon: icon('R', '#0a4ea2') },
  { id: 'it.mediaset.infinity', title: 'Mediaset Infinity', icon: icon('M', '#1d1d8f') },
  { id: 'dazn', title: 'DAZN', icon: icon('D', '#111111') },
  { id: 'it.now.tv', title: 'NOW', icon: icon('N', '#00a19a') },
  { id: 'com.apple.appletv', title: 'Apple TV', icon: icon('A', '#000000') },
  { id: 'spotify-beehive', title: 'Spotify', icon: icon('S', '#1db954') },
  { id: 'com.webos.app.browser', title: 'Browser web', icon: icon('B', '#5f6368') },
  { id: 'com.webos.app.photovideo', title: 'Galleria', icon: icon('G', '#8e44ad') },
]

export const FAKE_CHANNELS: Channel[] = [
  ['1', 'Rai 1'],
  ['2', 'Rai 2'],
  ['3', 'Rai 3'],
  ['4', 'Rete 4'],
  ['5', 'Canale 5'],
  ['6', 'Italia 1'],
  ['7', 'La7'],
  ['8', 'TV8'],
  ['9', 'Nove'],
  ['20', '20 Mediaset'],
  ['21', 'Rai 4'],
  ['22', 'Iris'],
].map(([number, name]) => ({ id: `1_7_${number}_0_0_0`, number, name }))

export const FAKE_INPUTS: TvInput[] = [
  { id: 'HDMI_1', label: 'HDMI 1', device: 'PlayStation 5', active: true },
  { id: 'HDMI_2', label: 'HDMI 2', device: 'Decoder', active: false },
  { id: 'HDMI_3', label: 'HDMI 3', device: null, active: false },
  { id: 'HDMI_4', label: 'HDMI 4', device: null, active: false },
]

const DEFAULT_ERROR: TvError = { code: 'command_failed', message: 'La TV non ha eseguito il comando.' }

const MAX_VOLUME = 100

export function createFakeTv(options: FakeTvOptions = {}): FakeTv {
  const paired = options.paired ?? false
  let tv: TvInfo | null = paired ? { ...(options.tv ?? FAKE_TV) } : null
  let state: ConnectionState = options.state ?? (paired ? 'connected' : 'unpaired')
  let audio: AudioState = { ...(options.audio ?? { volume: 12, muted: false }) }
  const found = (options.found ?? FAKE_FOUND).map((t) => ({ ...t }))
  const apps = (options.apps ?? FAKE_APPS).map((a) => ({ ...a }))
  const channels = (options.channels ?? FAKE_CHANNELS).map((c) => ({ ...c }))
  let inputs = (options.inputs ?? FAKE_INPUTS).map((i) => ({ ...i }))
  let favorites: Favorite[] | null = options.favorites ? clone(options.favorites) : null
  let channelIndex = 0
  let field: string | null = ''

  /** The open field, or the error of a TV without one. */
  function openField(): string {
    if (field === null) throw { ...DEFAULT_ERROR }
    return field
  }

  const calls: FakeCall[] = []
  const failures = new Map<TvMethod, TvError>()
  const subscribers = new Set<{ onState: (s: ConnectionState) => void; onAudio: (a: AudioState) => void }>()

  function setState(next: ConnectionState) {
    state = next
    for (const s of [...subscribers]) s.onState(next)
  }

  function setAudio(next: AudioState) {
    audio = { ...next }
    for (const s of [...subscribers]) s.onAudio({ ...audio })
  }

  /** Records the call, then fails or runs it. */
  function command<T>(method: TvMethod, args: unknown[], run: () => T): Promise<T> {
    calls.push({ method, args })
    const error = failures.get(method)
    if (error) return Promise.reject({ ...error })
    try {
      return Promise.resolve(run())
    } catch (reason) {
      return Promise.reject(reason)
    }
  }

  function changeVolume(delta: number) {
    if (audio.volume === null) return
    const volume = Math.min(MAX_VOLUME, Math.max(0, audio.volume + delta))
    setAudio({ volume, muted: audio.muted })
  }

  function moveChannel(delta: number) {
    if (channels.length === 0) return
    channelIndex = (channelIndex + delta + channels.length) % channels.length
  }

  return {
    get calls() {
      return calls
    },
    get state() {
      return state
    },
    get audio() {
      return { ...audio }
    },
    get field() {
      return field
    },
    setField(text) {
      field = text
    },
    fail(method, error = DEFAULT_ERROR) {
      failures.set(method, { ...error })
    },
    recover(method) {
      failures.delete(method)
    },
    setState,
    setAudio,

    discover: () => command('discover', [], () => found.map((t) => ({ ...t }))),
    pairWith: (address, ...rest) =>
      command('pairWith', [address, ...rest], () => {
        const name = rest[0]
        const known = found.find((t) => t.address === address)
        tv = {
          name: name ?? known?.name ?? 'TV LG',
          address,
          model: known?.model ?? FAKE_TV.model,
          mac: FAKE_TV.mac,
          wakeProven: false,
        }
        setState('connected')
        return { ...tv }
      }),
    cancelPairing: () => command('cancelPairing', [], () => setState('unpaired')),
    forget: () =>
      command('forget', [], () => {
        tv = null
        setState('unpaired')
      }),
    key: (key: Key) => command('key', [key], () => undefined),
    volumeUp: () => command('volumeUp', [], () => changeVolume(1)),
    volumeDown: () => command('volumeDown', [], () => changeVolume(-1)),
    setMute: (muted) => command('setMute', [muted], () => setAudio({ volume: audio.volume, muted })),
    channelUp: () => command('channelUp', [], () => moveChannel(1)),
    channelDown: () => command('channelDown', [], () => moveChannel(-1)),
    listApps: () => command('listApps', [], () => apps.map((a) => ({ ...a }))),
    launchApp: (id) => command('launchApp', [id], () => undefined),
    listChannels: () => command('listChannels', [], () => channels.map((c) => ({ ...c }))),
    openChannel: (id) =>
      command('openChannel', [id], () => {
        const index = channels.findIndex((c) => c.id === id)
        if (index >= 0) channelIndex = index
      }),
    listInputs: () => command('listInputs', [], () => inputs.map((i) => ({ ...i }))),
    switchInput: (id) =>
      command('switchInput', [id], () => {
        inputs = inputs.map((i) => ({ ...i, active: i.id === id }))
      }),
    typeText: (text) =>
      command('typeText', [text], () => {
        field = openField() + text
      }),
    deleteText: (count) =>
      command('deleteText', [count], () => {
        field = Array.from(openField()).slice(0, -count).join('')
      }),
    submitText: () => command('submitText', [], () => void openField()),
    textFocus: () => command('textFocus', [], () => field !== null),
    powerOff: () => command('powerOff', [], () => setState('off')),
    powerOn: () =>
      command('powerOn', [], () => {
        setState('waking')
        setState('connected')
        if (tv) tv = { ...tv, wakeProven: true }
      }),
    cancelWake: () => command('cancelWake', [], () => setState('off')),
    info: () => command('info', [], () => (tv ? { ...tv } : null)),
    loadFavorites: () => command('loadFavorites', [], () => (favorites === null ? null : clone(favorites))),
    saveFavorites: (list) =>
      command('saveFavorites', [clone(list)], () => {
        favorites = clone(list)
      }),
    resume: () =>
      command('resume', [], () => {
        if (tv && state !== 'connected') setState('connected')
      }),

    subscribe(onState, onAudio) {
      const subscriber = { onState, onAudio }
      subscribers.add(subscriber)
      return () => {
        subscribers.delete(subscriber)
      }
    },
  }
}

function clone(list: Favorite[]): Favorite[] {
  return list.map((f) => ({ ...f }))
}
