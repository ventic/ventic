import type { Sleep } from '~/utils/sleep'

/**
 * The sleep timer, as the player drives it — see utils/sleep.ts for what it is
 * and why it leaves the player rather than pausing it.
 */
export function useSleepTimer(ctx: {
  started: MaybeRefOrGetter<boolean>
  /** Playback ran out, which is what a timer set to "the end" waits for. */
  ended: MaybeRefOrGetter<boolean>
  osd: (text: string, ms?: number) => void
  exit: () => void
}) {
  const ui = useUiStore()
  const now = ref(Date.now())
  let warned = false

  // One that ran out with no film on has nothing left to stop.
  if (typeof ui.sleep === 'number' && ui.sleep <= now.value)
    ui.sleep = null

  function stop() {
    ui.sleep = null
    ctx.exit()
  }

  useIntervalFn(() => {
    now.value = Date.now()
    if (!toValue(ctx.started))
      return
    const due = sleepDue(ui.sleep, now.value, warned)
    if (due === 'stop')
      return stop()
    if (due === 'warn') {
      warned = true
      ctx.osd($t('Sleep timer: stopping in a minute'), 5000)
    }
  }, 1000)

  // Before the countdown to the next episode ever shows: that is the screen
  // somebody asleep would be rolled past.
  watch(() => toValue(ctx.ended), done => done && ui.sleep === 'end' && stop())

  const sleepText = computed(() => $t('{count} min', { count: sleepLeft(ui.sleep, now.value) }))

  function setSleep(to: Sleep) {
    ui.sleep = to
    warned = false
    now.value = Date.now()
    ctx.osd(to === null ? $t('Sleep timer off') : `${$t('Sleep timer')}: ${to === 'end' ? $t('When this ends') : sleepText.value}`)
  }

  function sleepIn(minutes: number) {
    setSleep(Date.now() + minutes * 60_000)
  }

  return { sleep: toRef(ui, 'sleep'), sleepText, setSleep, sleepIn }
}
