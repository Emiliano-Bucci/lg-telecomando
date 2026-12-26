import { emit } from '@tauri-apps/api/event'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, describe, expect, test, vi } from 'vitest'
import commands from '../../contract/commands.json'
import events from '../../contract/events.json'
import types from '../../contract/types.json'
import { isTvError } from './contract'
import type { TvApi, TvError, TvMethod } from './contract'

interface CommandSpec {
  command: string
  args: Record<string, unknown>
  response: unknown
}

interface Invocation {
  cmd: string
  args: unknown
}

const contract = commands as Record<TvMethod, CommandSpec>
const methods = Object.keys(contract) as TvMethod[]

const ADAPTER = './tauri'

// Imported at run time so that each test fails on its own while the adapter is missing.
async function createTv(): Promise<TvApi> {
  const module = (await import(/* @vite-ignore */ ADAPTER)) as { createTauriTv: () => TvApi }
  return module.createTauriTv()
}

/** Lets the pending IPC promises (listen, unlisten) settle. */
async function settle(): Promise<void> {
  for (let round = 0; round < 5; round++) await new Promise((resolve) => setTimeout(resolve, 0))
}

type Call = (tv: TvApi) => Promise<unknown>

/** Calls a method with the arguments of `contract/commands.json`, in signature order. */
function callWithContractArgs(method: TvMethod): Call {
  const values = Object.values(contract[method].args)
  return (tv) => (tv[method] as (...args: unknown[]) => Promise<unknown>)(...values)
}

afterEach(() => {
  clearMocks()
})

describe('ponte tauri', () => {
  test('ponte: ogni metodo chiama il suo comando', async () => {
    const invocations: Invocation[] = []
    const responses = new Map(methods.map((method) => [contract[method].command, contract[method].response]))
    mockIPC((cmd, args) => {
      invocations.push({ cmd, args })
      return responses.get(cmd)
    })
    const tv = await createTv()

    for (const method of methods) {
      const spec = contract[method]
      invocations.length = 0
      const result = await callWithContractArgs(method)(tv)

      expect(invocations, method).toHaveLength(1)
      expect(invocations[0].cmd, method).toBe(spec.command)
      expect(invocations[0].args ?? {}, method).toEqual(spec.args)
      if (spec.response !== null) expect(result, method).toEqual(spec.response)
      else expect(result ?? null, method).toBeNull()
    }
  })

  test('ponte: consegna gli eventi agli iscritti', async () => {
    mockIPC(() => null, { shouldMockEvents: true })
    const tv = await createTv()
    const first = { onState: vi.fn(), onAudio: vi.fn() }
    const second = { onState: vi.fn(), onAudio: vi.fn() }

    const unsubscribeFirst = tv.subscribe(first.onState, first.onAudio)
    const unsubscribeSecond = tv.subscribe(second.onState, second.onAudio)
    await settle()

    await emit(events.state.event, events.state.payload)
    await settle()
    for (const subscriber of [first, second]) {
      expect(subscriber.onState).toHaveBeenCalledTimes(1)
      expect(subscriber.onState).toHaveBeenCalledWith(events.state.payload)
      expect(subscriber.onAudio).not.toHaveBeenCalled()
    }

    await emit(events.audio.event, events.audio.payload)
    await settle()
    for (const subscriber of [first, second]) {
      expect(subscriber.onAudio).toHaveBeenCalledTimes(1)
      expect(subscriber.onAudio).toHaveBeenCalledWith(events.audio.payload)
      expect(subscriber.onState).toHaveBeenCalledTimes(1)
    }

    unsubscribeFirst()
    await settle()
    await emit(events.state.event, 'off')
    await emit(events.audio.event, { volume: 3, muted: true })
    await settle()
    expect(first.onState).toHaveBeenCalledTimes(1)
    expect(first.onAudio).toHaveBeenCalledTimes(1)
    expect(second.onState).toHaveBeenLastCalledWith('off')
    expect(second.onAudio).toHaveBeenLastCalledWith({ volume: 3, muted: true })

    unsubscribeSecond()
    await settle()
    await emit(events.state.event, 'connected')
    await emit(events.audio.event, events.audio.payload)
    await settle()
    expect(second.onState).toHaveBeenCalledTimes(2)
    expect(second.onAudio).toHaveBeenCalledTimes(2)
  })

  test('ponte: chi si iscrive riceve lo stato attuale', async () => {
    mockIPC((cmd) => (cmd === 'current' ? { state: 'unpaired', audio: events.audio.payload } : null), {
      shouldMockEvents: true,
    })
    const tv = await createTv()
    const onState = vi.fn()
    const onAudio = vi.fn()
    tv.subscribe(onState, onAudio)
    await settle()
    expect(onState.mock.calls).toEqual([['unpaired']])
    expect(onAudio.mock.calls).toEqual([[events.audio.payload]])
  })

  test('ponte: un evento arrivato prima vale più dello stato letto', async () => {
    let answer: (value: unknown) => void = () => undefined
    mockIPC((cmd) => (cmd === 'current' ? new Promise((resolve) => (answer = resolve)) : null), {
      shouldMockEvents: true,
    })
    const tv = await createTv()
    const onState = vi.fn()
    const stop = tv.subscribe(onState, vi.fn())
    await settle()
    await emit(events.state.event, 'connected')
    answer({ state: 'reconnecting', audio: null })
    await settle()
    expect(onState.mock.calls).toEqual([['connected']])
    stop()
  })

  test('ponte: errori nel formato del contratto', async () => {
    const examples = (types as Record<string, unknown[]>).TvError as TvError[]
    const failing = new Map<string, unknown>()
    mockIPC((cmd) => {
      if (failing.has(cmd)) throw failing.get(cmd)
      return null
    })
    const tv = await createTv()

    // A TvError coming from Rust reaches the caller unchanged.
    for (const method of methods) {
      const error = examples[methods.indexOf(method) % examples.length]
      failing.clear()
      failing.set(contract[method].command, error)
      await expect(callWithContractArgs(method)(tv), method).rejects.toEqual(error)
    }

    // Anything else (an IPC failure, a panic message) becomes a TvError too.
    for (const raw of ['command key not found', new Error('IPC rotto'), undefined]) {
      failing.clear()
      failing.set(contract.key.command, raw)
      const rejection = await tv.key('HOME').then(
        () => 'resolved',
        (reason: unknown) => reason,
      )
      expect(isTvError(rejection), String(raw)).toBe(true)
      expect((rejection as TvError).message.length, String(raw)).toBeGreaterThan(0)
    }
  })
})
