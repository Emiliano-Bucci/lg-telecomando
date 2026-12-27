/** A release of the sheet. distance: px dragged down from the open position; velocity: px/ms, positive
 * downwards; height: sheet height in px; stillMs: how long the finger was still before the release. */
export type Release = { distance: number; velocity: number; height: number; stillMs: number }

/** Speed past which a flick decides on its own, in px/ms. */
const FLICK = 0.5
/** A finger still for longer than this has no velocity left, in ms. */
const STILL = 50
/** Longest distance needed to close, in px. */
const MAX_DISTANCE = 120

/** Velocity left at the release: 0 when the finger had stopped. */
export function releaseVelocity(velocity: number, stillMs: number): number {
  return stillMs > STILL ? 0 : velocity
}

/** Whether a released sheet closes: a fast flick decides, otherwise the distance against the threshold. */
export function shouldDismiss({ distance, velocity, height, stillMs }: Release): boolean {
  const v = releaseVelocity(velocity, stillMs)
  if (v > FLICK) return true
  if (v < -FLICK) return false
  return distance > Math.min(MAX_DISTANCE, height / 3)
}
