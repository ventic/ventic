import type { CastDevice, CastPlay } from '~/utils/cast'
import type { TelevisionStatus } from '~/utils/dlna'

/** How often a television is asked how it is getting on, in seconds. */
const EVERY = 3

/**
 * The film on a television with no Ventic of its own (see utils/dlna.ts).
 *
 * Another Ventic reports back by itself — how far it has got, that it was
 * stopped — and a television says nothing unless asked. So this asks: for the
 * progress this library keeps, for the buttons on the screen that cast it, and
 * to notice the film is over, which is when to stop serving it. A store rather
 * than the player page's business, because leaving that page is the ordinary
 * way to use a cast.
 */
export const useTelevisionStore = defineStore('television', () => {
  const library = useLibraryStore()
  const downloads = useDownloadsStore()

  const film = shallowRef<{ device: CastDevice } & Pick<CastPlay, 'kind' | 'id' | 'season' | 'episode'> | null>(null)
  const position = ref(0)
  const duration = ref(0)
  const playing = ref(false)
  /** It ran to the end, rather than being stopped: what an episode after it waits for. */
  const finished = ref(false)

  /** Answers in a row that said there is nothing on, and times it said nothing at all. */
  let idle = 0
  let silent = 0
  let ticks = 0
  let sending = false

  function start(device: CastDevice, play: Omit<CastPlay, 'url'>) {
    keep()
    film.value = { device, kind: play.kind, id: play.id, season: play.season, episode: play.episode }
    position.value = play.position
    duration.value = play.duration ?? 0
    playing.value = true
    finished.value = false
    idle = silent = ticks = 0
  }

  /** The film is somebody else's to end: Stop was pressed here, or another device was picked. */
  function forget() {
    keep()
    film.value = null
  }

  /**
   * Send another film, deaf to the set until that is done. It is stopped on the
   * way to the new one, and may say so for as long as that takes to open: heard
   * as the end of this one, it would take down what the new one is read from.
   */
  async function send<T>(cast: () => Promise<T>) {
    sending = true
    try {
      return await cast()
    }
    finally {
      sending = false
      idle = silent = 0
    }
  }

  function keep() {
    const on = film.value
    if (on?.id && duration.value)
      library.record({ type: on.kind === 'tv' ? 'tv' : 'movie', id: Number(on.id) }, on.season, on.episode, position.value, duration.value)
  }

  /** Over, and nobody pressed Stop on this side: the end, the set's own remote, or the set switched off. */
  async function over() {
    keep()
    // The last answer is up to a few seconds old, so the end is near enough.
    finished.value = duration.value > 0 && position.value > duration.value - 4 * EVERY
    film.value = null
    // Both at once: another film sent off in between would be the one given back.
    await Promise.all([shareEngine(false).catch(() => {}), downloads.giveBack()])
  }

  function heard(status: TelevisionStatus) {
    silent = 0
    downloads.stillLent()
    // Stopped or empty, and said twice: between a seek and the picture some sets
    // are for a moment neither.
    if (/^(?:STOPPED|NO_MEDIA_PRESENT)$/.test(status.state)) {
      if (++idle > 1)
        over()
      return
    }
    idle = 0
    playing.value = status.state !== 'PAUSED_PLAYBACK'
    // Plenty report a zero while they load, which is not where the film is.
    if (status.duration)
      duration.value = status.duration
    if (status.position)
      position.value = status.position
  }

  async function ask() {
    const on = film.value
    if (!on)
      return
    const status = await televisionStatus(on.device.tv!).catch(() => null)
    // Another film, or none, by the time it answered.
    if (film.value !== on || sending)
      return
    if (status)
      heard(status)
    else if (++silent > 10)
      over()
  }

  // Counted on here between answers, or the clock on screen moves in steps.
  const { pause, resume } = useIntervalFn(() => {
    if (sending)
      return
    ticks++
    if (playing.value && (!duration.value || position.value < duration.value))
      position.value++
    if (ticks % EVERY === 0)
      ask()
    if (ticks % 15 === 0)
      keep()
  }, 1000, { immediate: false })
  watch(film, on => on ? resume() : pause())

  async function toggle() {
    const tv = film.value?.device.tv
    if (!tv)
      return
    const now = !playing.value
    playing.value = now
    await (now ? televisionPlay(tv) : televisionPause(tv)).catch(() => (playing.value = !now))
    if (!now)
      keep()
  }

  async function jump(by: number) {
    const tv = film.value?.device.tv
    if (!tv)
      return
    const from = position.value
    position.value = Math.max(0, Math.min(from + by, duration.value || Number.POSITIVE_INFINITY))
    await televisionSeek(tv, position.value).catch(() => (position.value = from))
  }

  return { film, position, duration, playing, finished, start, forget, send, toggle, jump }
})
