/**
 * The sleep timer: for the film started in bed.
 *
 * It ends the way a child's watch time does — the player leaves, which saves
 * the place and lets go of the screen. Pausing would do neither on a
 * television: the activity holds the screen on for as long as a film is up,
 * paused or not, so the set would sit there all night on a still.
 *
 * Kept on the `ui` store rather than in the player, because the next episode is
 * a new player and the timer is about the evening, not the file. Never written
 * down: a timer from last night is nobody's wish tonight.
 */

/** When to stop: a moment, in `Date.now()`'s milliseconds, or the end of what is playing. */
export type Sleep = number | 'end' | null

/** What the panel offers, in minutes. */
export const SLEEP_MINUTES = [15, 30, 45, 60, 90, 120]

/** Said this long before it happens, which is time enough to find the remote. */
export const SLEEP_WARNING = 60_000

/**
 * What a timer asks for at `now`. `warned` is whether the warning has been
 * said, so that a timer set for less than it, or a laptop woken inside the last
 * minute, still says it once and only once.
 */
export function sleepDue(sleep: Sleep, now: number, warned: boolean): 'stop' | 'warn' | '' {
  if (typeof sleep !== 'number')
    return ''
  if (now >= sleep)
    return 'stop'
  return !warned && sleep - now <= SLEEP_WARNING ? 'warn' : ''
}

/** Whole minutes to go, rounded up: "1 min" until the moment it stops. */
export function sleepLeft(sleep: Sleep, now: number) {
  return typeof sleep === 'number' ? Math.max(0, Math.ceil((sleep - now) / 60_000)) : 0
}
