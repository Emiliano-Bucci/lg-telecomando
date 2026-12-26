// The TV the app talks to: the Tauri adapter in the phone build, the TV in
// memory in the "simulata" build. The fake TV is imported only in the
// "simulata" branch, which Vite removes from the phone build.

import type { TvApi } from './contract'
import { createTauriTv } from './tauri'

export async function createTv(): Promise<TvApi> {
  if (import.meta.env.MODE === 'simulata') {
    const { createFakeTv } = await import('./fake')
    const fake = createFakeTv()
    return {
      ...fake,
      // Like the real TV, the state (and the audio) arrive as soon as the app subscribes.
      subscribe(onState, onAudio) {
        let active = true
        const stop = fake.subscribe(onState, onAudio)
        queueMicrotask(() => {
          if (!active) return
          onState(fake.state)
          onAudio(fake.audio)
        })
        return () => {
          active = false
          stop()
        }
      },
    }
  }
  return createTauriTv()
}
