import { expect, test } from 'vitest'

// distance: px dragged down from the open position; velocity: px/ms, positive downwards;
// height: sheet height in px; stillMs: how long the finger has been still before the release.
type Release = { distance: number; velocity: number; height: number; stillMs: number }
type DismissModule = { shouldDismiss: (release: Release) => boolean }

test('rilascio: distanza e velocità', async () => {
  // Loaded at run time, so that a run of other files together with this one does not break on import.
  const modulePath = './shouldDismiss'
  const { shouldDismiss } = (await import(/* @vite-ignore */ modulePath)) as DismissModule
  const tall = 600 // threshold = min(120, 600 / 3) = 120
  const short = 240 // threshold = min(120, 240 / 3) = 80

  // From still, only the distance counts, against the lower of 120 px and a third of the height.
  expect(shouldDismiss({ distance: 100, velocity: 0, height: tall, stillMs: 0 })).toBe(false)
  expect(shouldDismiss({ distance: 119, velocity: 0, height: tall, stillMs: 0 })).toBe(false)
  expect(shouldDismiss({ distance: 121, velocity: 0, height: tall, stillMs: 0 })).toBe(true)
  expect(shouldDismiss({ distance: 79, velocity: 0, height: short, stillMs: 0 })).toBe(false)
  expect(shouldDismiss({ distance: 81, velocity: 0, height: short, stillMs: 0 })).toBe(true)
  expect(shouldDismiss({ distance: 100, velocity: 0, height: short, stillMs: 0 })).toBe(true)

  // A fast flick down closes it even when it is short of the threshold.
  expect(shouldDismiss({ distance: 30, velocity: 0.6, height: tall, stillMs: 0 })).toBe(true)
  expect(shouldDismiss({ distance: 5, velocity: 2, height: tall, stillMs: 10 })).toBe(true)

  // A fast flick up keeps it open even past the threshold.
  expect(shouldDismiss({ distance: 300, velocity: -0.6, height: tall, stillMs: 0 })).toBe(false)
  expect(shouldDismiss({ distance: 200, velocity: -2, height: short, stillMs: 10 })).toBe(false)

  // Slow movements fall back to the distance.
  expect(shouldDismiss({ distance: 30, velocity: 0.4, height: tall, stillMs: 0 })).toBe(false)
  expect(shouldDismiss({ distance: 200, velocity: -0.4, height: tall, stillMs: 0 })).toBe(true)

  // Exactly on a limit is not past it.
  expect(shouldDismiss({ distance: 120, velocity: 0, height: tall, stillMs: 0 })).toBe(false)
  expect(shouldDismiss({ distance: 30, velocity: 0.5, height: tall, stillMs: 0 })).toBe(false)
  expect(shouldDismiss({ distance: 200, velocity: -0.5, height: tall, stillMs: 0 })).toBe(true)
  expect(shouldDismiss({ distance: 30, velocity: 3, height: tall, stillMs: 50 })).toBe(true)

  // A finger still for more than 50 ms has no velocity left.
  expect(shouldDismiss({ distance: 30, velocity: 3, height: tall, stillMs: 60 })).toBe(false)
  expect(shouldDismiss({ distance: 200, velocity: -3, height: tall, stillMs: 60 })).toBe(true)
  expect(shouldDismiss({ distance: 30, velocity: 3, height: tall, stillMs: 40 })).toBe(true)
})
