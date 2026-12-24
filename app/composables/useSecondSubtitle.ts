import type { Subtitle } from '~/utils/subtitles'

/**
 * A second line of subtitles, at the top of the picture: the film's own
 * language over yours, for learning one, or two people's over each other's.
 *
 * mpv draws it (`secondary-sid`), and where the page draws the cues so does the
 * page. What it can't be everywhere is a track inside the file: ExoPlayer hands
 * over the text of one, the main line's, so there this is downloaded files only
 * — which the panel says by not listing the others.
 *
 * The language is remembered (`settings.secondSub`) and the choice is quiet:
 * putting it back never spends a download, since nobody asked for this film's.
 */
export function useSecondSubtitle(ctx: {
  native: boolean
  ipc: (command: unknown[]) => Promise<any>
  readProps: (names: string[]) => Promise<Record<string, any> | null>
}) {
  const { native, ipc } = ctx
  /** mpv's track for it, or 'no'. */
  const sid = ref<number | 'no'>('no')
  /** The downloaded file it is showing, if it is one. */
  const url = ref('')
  const on = computed(() => sid.value !== 'no' || !!url.value)

  async function show(id: number | 'no') {
    url.value = ''
    sid.value = id
    if (native)
      await ipc(['set_property', 'secondary-sid', id])
  }

  /** A file that has been read (`probe`). False where mpv wouldn't take it. */
  async function load(file: Subtitle, lang: { name: string, code: string }) {
    if (native) {
      const source = await mpvSource(file)
      const subs = async () => ((await ctx.readProps(['track-list']))?.['track-list'] as any[] ?? []).filter(t => t.type === 'sub')
      const had = await subs()
      // `cached` would select it as the main one: found by its name here
      // instead, and added without being selected ('auto') if it isn't there.
      let track = had.find(t => t['external-filename'] === source)
      if (!track) {
        await ipc(['sub-add', source, 'auto', lang.name, lang.code])
        track = (await subs()).find(t => !had.some(h => h.id === t.id))
      }
      if (!track)
        return false
      await show(track.id)
    }
    url.value = file.url
    return true
  }

  /** A fresh mpv has none. */
  function forget() {
    sid.value = 'no'
    url.value = ''
  }

  return { sid, url, on, show, load, forget }
}
