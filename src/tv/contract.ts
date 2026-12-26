// Contract between the Rust side and the UI. The JSON form of every type is
// fixed by the files in `contract/`; Rust (crates/webos/src/model.rs) and the
// UI both test against them.

export const CONNECTION_STATES = [
  'unpaired',
  'searching',
  'awaiting_confirmation',
  'refused',
  'connecting',
  'connected',
  'reconnecting',
  'off',
  'waking',
  'unreachable',
] as const

export type ConnectionState = (typeof CONNECTION_STATES)[number]

export const KEYS = [
  'UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER', 'BACK', 'HOME', 'MENU',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
] as const

export type Key = (typeof KEYS)[number]

export interface TvInfo {
  name: string
  address: string
  model: string | null
  mac: string | null
  /** Wake-on-LAN has already switched this TV on at least once. */
  wakeProven: boolean
}

export interface TvApp {
  id: string
  title: string
  /** Icon as a data URL. */
  icon: string | null
}

export interface Channel {
  id: string
  /** As the TV reports it, e.g. "501". */
  number: string
  name: string
}

export interface TvInput {
  id: string
  label: string
  /** Name of the connected device, if the TV knows it. */
  device: string | null
  active: boolean
}

export interface AudioState {
  /** Absent when the TV does not report it. */
  volume: number | null
  muted: boolean
}

export type FavoriteKind = 'app' | 'channel' | 'input'

export interface Favorite {
  kind: FavoriteKind
  id: string
  title: string
  /** Channel number, for channels only. */
  number: string | null
  /** Icon as a data URL, for apps only: shown even while the TV is off. */
  icon: string | null
}

export interface TvError {
  code: string
  message: string
}

export type Unsubscribe = () => void

/** Everything the UI can ask the TV. Every command rejects with a `TvError`. */
export interface TvApi {
  discover(): Promise<TvInfo[]>
  pairWith(address: string, name?: string): Promise<TvInfo>
  cancelPairing(): Promise<void>
  forget(): Promise<void>
  key(key: Key): Promise<void>
  volumeUp(): Promise<void>
  volumeDown(): Promise<void>
  setMute(muted: boolean): Promise<void>
  channelUp(): Promise<void>
  channelDown(): Promise<void>
  listApps(): Promise<TvApp[]>
  launchApp(id: string): Promise<void>
  listChannels(): Promise<Channel[]>
  openChannel(id: string): Promise<void>
  listInputs(): Promise<TvInput[]>
  switchInput(id: string): Promise<void>
  /** Adds text at the cursor of the field open on the TV. */
  typeText(text: string): Promise<void>
  /** Deletes `count` characters before the cursor. */
  deleteText(count: number): Promise<void>
  /** Enter of the TV keyboard. */
  submitText(): Promise<void>
  /** Whether a text field is open on the TV; `null` when it does not say. */
  textFocus(): Promise<boolean | null>
  powerOff(): Promise<void>
  powerOn(): Promise<void>
  cancelWake(): Promise<void>
  info(): Promise<TvInfo | null>
  /** `null` when favorites were never saved, `[]` when all were removed. */
  loadFavorites(): Promise<Favorite[] | null>
  saveFavorites(favorites: Favorite[]): Promise<void>
  resume(): Promise<void>
  subscribe(onState: (state: ConnectionState) => void, onAudio: (audio: AudioState) => void): Unsubscribe
}

export type TvMethod = Exclude<keyof TvApi, 'subscribe'>

// Runtime validators.

type Fields = Record<string, unknown>

const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isString = (value: unknown): value is string => typeof value === 'string'
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'
const isStringOrNull = (value: unknown): value is string | null => value === null || isString(value)
const isDataUrlOrNull = (value: unknown): value is string | null =>
  value === null || (isString(value) && value.startsWith('data:'))

export const isConnectionState = (value: unknown): value is ConnectionState =>
  (CONNECTION_STATES as readonly unknown[]).includes(value)

export const isKey = (value: unknown): value is Key => (KEYS as readonly unknown[]).includes(value)

export const isTvInfo = (value: unknown): value is TvInfo =>
  isRecord(value) &&
  isString(value.name) &&
  isString(value.address) &&
  isStringOrNull(value.model) &&
  isStringOrNull(value.mac) &&
  isBoolean(value.wakeProven)

export const isTvApp = (value: unknown): value is TvApp =>
  isRecord(value) && isString(value.id) && isString(value.title) && isDataUrlOrNull(value.icon)

export const isChannel = (value: unknown): value is Channel =>
  isRecord(value) && isString(value.id) && isString(value.number) && isString(value.name)

export const isTvInput = (value: unknown): value is TvInput =>
  isRecord(value) &&
  isString(value.id) &&
  isString(value.label) &&
  isStringOrNull(value.device) &&
  isBoolean(value.active)

export const isAudioState = (value: unknown): value is AudioState =>
  isRecord(value) &&
  (value.volume === null || (typeof value.volume === 'number' && Number.isInteger(value.volume) && value.volume >= 0)) &&
  isBoolean(value.muted)

export const isFavorite = (value: unknown): value is Favorite =>
  isRecord(value) &&
  (value.kind === 'app' || value.kind === 'channel' || value.kind === 'input') &&
  isString(value.id) &&
  isString(value.title) &&
  isStringOrNull(value.number) &&
  isDataUrlOrNull(value.icon)

export const isTvError = (value: unknown): value is TvError =>
  isRecord(value) && isString(value.code) && isString(value.message)
