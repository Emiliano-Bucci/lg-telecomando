import { describe, expect, test, vi } from 'vitest'
import { isTvApp, isTvError } from './contract'
import { createFakeTv } from './fake'

describe('tv finta', () => {
  test('tv finta: registra i comandi e notifica lo stato', async () => {
    const tv = createFakeTv({ paired: true, state: 'connected', audio: { volume: 12, muted: false } })
    const onState = vi.fn()
    const onAudio = vi.fn()
    const unsubscribe = tv.subscribe(onState, onAudio)

    await tv.key('UP')
    await tv.launchApp('netflix')
    expect(tv.calls).toEqual([
      { method: 'key', args: ['UP'] },
      { method: 'launchApp', args: ['netflix'] },
    ])

    await tv.volumeUp()
    expect(onAudio).toHaveBeenLastCalledWith({ volume: 13, muted: false })
    await tv.setMute(true)
    expect(onAudio).toHaveBeenLastCalledWith({ volume: 13, muted: true })

    await tv.powerOff()
    expect(onState).toHaveBeenLastCalledWith('off')
    expect(tv.calls.at(-1)).toEqual({ method: 'powerOff', args: [] })

    const apps = await tv.listApps()
    expect(apps.length).toBeGreaterThan(0)
    for (const app of apps) expect(isTvApp(app)).toBe(true)

    unsubscribe()
    const notified = onState.mock.calls.length + onAudio.mock.calls.length
    await tv.volumeDown()
    await tv.forget()
    expect(onState.mock.calls.length + onAudio.mock.calls.length).toBe(notified)
    expect(tv.calls.slice(-2)).toEqual([
      { method: 'volumeDown', args: [] },
      { method: 'forget', args: [] },
    ])
  })

  test('tv finta: un comando può fallire', async () => {
    const tv = createFakeTv({ paired: true, state: 'connected' })
    const error = { code: 'command_failed', message: 'La TV non ha aperto DAZN.' }
    tv.fail('launchApp', error)

    await expect(tv.launchApp('dazn')).rejects.toEqual(error)
    expect(tv.calls).toContainEqual({ method: 'launchApp', args: ['dazn'] })
    await expect(tv.key('HOME')).resolves.toBeUndefined()

    tv.fail('powerOff')
    const rejection = await tv.powerOff().then(
      () => undefined,
      (reason: unknown) => reason,
    )
    expect(isTvError(rejection)).toBe(true)
  })
})
