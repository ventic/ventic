import type { DiskSpace, EngineFile, EngineTorrent, Room, Started } from '~/utils/torrents'
import { mdiAlertCircleOutline, mdiCheckCircleOutline, mdiFormatListBulleted, mdiPauseCircleOutline, mdiTrayArrowDown } from '@mdi/js'
import { invoke } from '@tauri-apps/api/core'

export type StatusKey = 'downloading' | 'done' | 'paused' | 'error' | 'checking'
export type FilterKey = 'all' | StatusKey

/** Chip label + colour for whatever the engine says a torrent is doing. */
export const TORRENT_STATUS: Record<StatusKey, { text: () => string, color: string }> = {
  downloading: { text: () => $t('Downloading'), color: 'primary' },
  done: { text: () => $t('Completed'), color: 'success' },
  paused: { text: () => $t('Paused'), color: 'warning' },
  checking: { text: () => $t('Metadata'), color: 'info' },
  error: { text: () => $t('Error'), color: 'error' },
}

/** The left rail, qBittorrent-style: one row per state with a live count. */
// `title` is a function for the same reason SECTIONS' is: this list is built
// when the module loads, before `$t` has a locale to read — and the label has
// to change when the language does.
export const FILTERS: { value: FilterKey, title: () => string, icon: string }[] = [
  { value: 'all', title: () => $t('All'), icon: mdiFormatListBulleted },
  { value: 'downloading', title: () => $t('Downloading'), icon: mdiTrayArrowDown },
  { value: 'done', title: () => $t('Completed'), icon: mdiCheckCircleOutline },
  { value: 'paused', title: () => $t('Paused'), icon: mdiPauseCircleOutline },
  { value: 'error', title: () => $t('Errored'), icon: mdiAlertCircleOutline },
]

export function torrentStatus(t: EngineTorrent): StatusKey {
  const s = t.stats
  if (s?.error)
    return 'error'
  if (s?.state === 'paused')
    return 'paused'
  if (s?.finished)
    return 'done'
  if (!s || s.state === 'initializing')
    return 'checking'
  return 'downloading'
}

export function percentOf(t: EngineTorrent) {
  const s = t.stats
  return s?.total_bytes ? Math.min(100, (s.progress_bytes / s.total_bytes) * 100) : 0
}

export const useDownloadsStore = defineStore('downloads', () => {
  /** Rate ceilings and the storage folder are the user's, not ours. */
  const settings = useSettingsStore()
  const library = useLibraryStore()
  const torrents = ref<EngineTorrent[]>([])
  const offline = ref(false)
  const loaded = ref(false)
  let lastFail = 0
  /** Polls in a row with no answer. An engine starting over — a VPN, a proxy, a drive — is back within a second or two. */
  let fails = 0

  /**
   * When each torrent was last played, or first seen if it never was. Drives
   * eviction, so it outlives the session; pruned to what the engine still holds
   * so a re-added title doesn't inherit the timestamp of the copy we deleted.
   */
  const touched = useLocalStorage<Record<string, number>>('ventic.touched', {})

  /**
   * Which torrent, and which file inside it, a title was last played from —
   * keyed the way watch progress is (`movie:603`, `tv:1396:2:3`). A finished
   * one plays straight off the disk: no TMDB, no sources, no peers. That is all
   * "offline" is here, so it outlives the session and is pruned to what the
   * engine still holds.
   */
  const cached = useLocalStorage<Record<string, { hash: string, file: number }>>('ventic.cached', {})

  /**
   * Downloads the engine remembers and can't open, their drive not being plugged
   * in (src-tauri/src/away.rs). It has them again by itself once it is.
   */
  const away = shallowRef<{ hash: string, folder: string }[]>([])

  function cachedFor(key: string) {
    const copy = key && cached.value[key]
    return copy && !away.value.some(a => a.hash === copy.hash) ? copy : null
  }

  /**
   * The release a title was last picked by hand from, by info hash. `cached`
   * can't carry that: it is pruned to what the engine holds, and a stream is
   * deleted the moment the player closes — so Resume on a film streamed from a
   * hand-picked 720p searched again and played the recommended 1080p instead.
   *
   * ponytail: never pruned, one short entry per title picked by hand.
   */
  const picked = useLocalStorage<Record<string, string>>('ventic.picked', {})

  /**
   * Forget the hand-picked release for a title. Its whole job is to be preferred
   * the next time this title is played, which is the wrong thing to do with one
   * the user has just given up on — see `exclude` in `startTorrent`, which only
   * covers the play it was given up in.
   */
  function unpick(key: string) {
    if (key)
      delete picked.value[key]
  }

  /**
   * The same map read backwards: which title a torrent, or one file in it, was
   * downloaded for. This is what lets the downloads page play something as the
   * film it is rather than as a bare magnet — see `filedAs`.
   */
  function titleFor(hash: string, index: number | null = null, file?: EngineFile) {
    return filedAs(cached.value, hash, index, file)
  }

  /**
   * Films the user already had, keyed the same way: an absolute path they
   * pointed at under "Local file". Nothing here ever goes looking for one — the
   * app has no idea what is on the disk until it is told — and nothing prunes
   * this list either, since the file is theirs and not ours to have an opinion
   * about. A path that has since moved fails in mpv, which says so.
   *
   * It is on this device as much as any download, so offline treats it as one:
   * listed (`onDevice`), its pages kept (`keeps`) and fetched as it is filed.
   */
  const local = useLocalStorage<Record<string, string>>('ventic.local', {})

  function localFor(key: string) {
    return (key && local.value[key]) || ''
  }

  /** What a file of the user's own is called, which is all a subtitle search has to match it by. */
  const fileName = (path: string) => path.split(/[/\\]/).pop()

  /** Attach a file to a title, or detach it again with an empty path. */
  function setLocal(key: string, path: string) {
    if (!key)
      return
    if (!path) {
      delete local.value[key]
      return
    }
    local.value[key] = path
    readyOffline(key, fileName(path))
  }

  /** User's own ceiling on the cache, in bytes. 0 = whatever the disk allows. */
  const cap = useLocalStorage('ventic.storageCap', 0)

  const disk = ref<DiskSpace | null>(null)
  const used = computed(() => usedBytes(torrents.value))
  const budget = computed(() => diskBudget(disk.value, used.value, cap.value))

  /**
   * Where streams are written, which is also what makes a torrent one
   * (`isStream`). Asked once; '' until the backend answers, and for good where
   * there is none, which leaves everything a download.
   */
  const streamDir = ref('')
  invoke<string>('stream_folder').then(dir => {
    streamDir.value = dir
    setStreamDir(dir)
  }).catch(() => {})

  /**
   * Largest single file the storage folder will take, `Infinity` when nothing
   * caps it — a FAT32 stick in a TV stops at 4 GiB (see `storageVolumes`).
   *
   * Separate from `budget` on purpose: the budget is how much of the disk the
   * cache may fill and is what eviction works against, while this is a ceiling
   * on one file that no amount of deleting will raise.
   */
  const fileLimit = ref(Number.POSITIVE_INFINITY)

  /** What `shouldStream` weighs a film against on this device. */
  const room = computed<Room>(() => ({
    budget: budget.value,
    drive: diskBudget(disk.value, used.value),
    fileLimit: fileLimit.value,
  }))

  /** The biggest film this device can keep — what Play prefers, and Download insists on. */
  const fits = computed(() => Math.min(budget.value, fileLimit.value))

  /**
   * What is playing: the torrent (-1 for a link) and the file in it, its length
   * — which is how `onDisk` knows when all of it has arrived — and whether the
   * engine was downloading it before Play was pressed (`Started.running`).
   */
  const playing = shallowRef<Pick<Started, 'id' | 'index' | 'length' | 'url' | 'running'> | null>(null)
  /**
   * The film another device on the network is reading from here, for as long as
   * it does (`lend`). Apart from `playing`, because the player is free again
   * once a film is cast: something else starts on this screen, and what the
   * television is on must be neither paused for it nor put away with it.
   */
  const lent = shallowRef<typeof playing.value>(null)
  /** When that device was last heard from. */
  let heard = 0
  /** The torrents being watched, here or there: never evicted, and never held back for Wi-Fi. */
  const watching = computed(() => [playing.value, lent.value].flatMap(p => p ? [p.id] : []))
  /** What `focus` paused, so it can be put back; null while it holds nothing. */
  let paused: number[] | null = null

  /**
   * Drop what the engine no longer holds. Only ever called with a list the
   * engine actually answered with: pruning against the empty list an offline
   * engine leaves behind would throw away every play time and every cached
   * copy, so a slow-starting engine would cost the whole eviction order. And
   * never what is only `away`: one start without the drive used to cost every
   * film on it its place in here for good.
   */
  function prune() {
    const seen = [...torrents.value.map(t => t.info_hash), ...away.value.map(a => a.hash)]
    // Rebuilt only when it would really change — this runs every two seconds,
    // and a fresh object each tick rewrites the whole map to localStorage.
    if (seen.length !== Object.keys(touched.value).length || seen.some(hash => !touched.value[hash]))
      touched.value = Object.fromEntries(seen.map(hash => [hash, touched.value[hash] ?? Date.now()]))

    for (const [key, entry] of Object.entries(cached.value)) {
      if (!seen.includes(entry.hash))
        delete cached.value[key]
    }
  }

  async function refresh() {
    try {
      const list = await listTorrents()
      // After the list, never before: the engine works out what is away before it
      // answers at all. Off Tauri there is no engine of ours to ask.
      const gone = await invoke<typeof away.value>('downloads_away').catch(() => away.value)
      if (JSON.stringify(gone) !== JSON.stringify(away.value))
        away.value = gone
      torrents.value = list
      offline.value = false
      fails = 0
      prune()
    }
    catch {
      offline.value = true
      lastFail = Date.now()
      fails++
    }
    finally {
      loaded.value = true
    }
  }

  /**
   * Start something for a title and remember what it turned out to be, so the
   * next play can go straight to that copy. Every Play and Download button in
   * the app comes through here — `startTorrent` on its own has no idea what
   * title it is fetching.
   *
   * `keep` is the Download button: the film comes down whole whatever the
   * storage setting says, so only a copy that fits is ever picked — both
   * ceilings are on the size of that one file, so the tighter one wins. Play
   * streams whatever this device can't keep instead (`shouldStream`), so it may
   * pick a copy too big for the disk, and only prefers one that isn't.
   */
  async function start(key: string, options: Parameters<typeof startTorrent>[0], keep = false) {
    const mode = settings.playMode
    const started = await startTorrent({
      ...keep
        ? { maxBytes: fits.value }
        : { room: mode === 'auto' ? fits.value : undefined, streamIf: (bytes: number) => shouldStream(bytes, mode, room.value) },
      cached: cachedFor(key),
      local: localFor(key),
      prefer: (key && picked.value[key]) || undefined,
      ...options,
    })
    // Kept means on the disk, and a link a source resolved itself (a debrid
    // addon's) never touches the engine: the Download button said "In
    // downloads" over an empty page, and a season counted every episode done.
    // A file of the user's own is already kept.
    if (keep && started.url && !localFor(key))
      throw new Error($t('Your sources offer this only as a link to play, so there is nothing to download.'))
    // A direct link leaves nothing on the disk to come back to, so there is no
    // offline copy to file — and filing an empty hash would shadow a real one.
    if (key && started.hash) {
      cached.value[key] = { hash: started.hash, file: started.index }
      // A magnet is a release someone chose: the picker, or the downloads page.
      if (options.magnet)
        picked.value[key] = started.hash
    }
    // A download is for watching later, perhaps on a plane: its pages, pictures
    // and subtitles come now, while there is a network to fetch them.
    if (keep && key && started.hash)
      readyOffline(key, started.torrent?.name)
    return started
  }

  /**
   * Titles with a copy on this device to watch with no network, as `type:id` —
   * every title a kept download (not a stream) or a file of the user's own is
   * filed under. What offline mode lists in place of TMDB's pages.
   */
  const onDevice = computed(() => {
    const kept = new Set(torrents.value.filter(t => !isStream(t.output_folder)).map(t => t.info_hash))
    const keys = Object.entries(cached.value).filter(([, c]) => kept.has(c.hash)).map(([key]) => key)
    return new Set([...keys, ...Object.keys(local.value)].map(key => parseKey(key).title))
  })

  /**
   * Whether a title's TMDB pages are worth keeping for offline — see `tmdb`. A
   * download's are, a stream's aren't (it is gone once watched), and one just
   * added, which the engine hasn't listed yet, counts as a download.
   */
  function keeps(title: string) {
    const streams = new Set(torrents.value.filter(t => isStream(t.output_folder)).map(t => t.info_hash))
    return Object.entries(cached.value).some(([key, c]) => parseKey(key).title === title && !streams.has(c.hash))
      || Object.keys(local.value).some(key => parseKey(key).title === title)
  }

  offlineTitles.keeps = keeps

  /** `prepareOffline` for one download, with this device's subtitle settings. */
  function readyOffline(key: string, release?: string) {
    const subtitles = settings.autoSubs && settings.subLang
      ? { lang: settings.subLang, subdl: settings.subdlKey, subsource: settings.subsourceKey, opensubtitles: useRuntimeConfig().public.OPENSUBTITLES_API }
      : undefined
    return prepareOffline({ key, release, subtitles })
      .then(detail => detail && library.remember(detail))
      .catch(() => {})
  }

  /**
   * Downloads still missing their subtitles — the ones a spent quota, a dead
   * file or no network turned away when they were added, and any from before
   * there was such a thing — asked for again when there is a network to ask
   * with: at startup and on getting one back (plugins/offline.client.ts). Not
   * oftener than every ten minutes, so a flapping Wi-Fi asks once.
   */
  let caughtUp = 0
  async function catchUp() {
    if (!settings.autoSubs || !settings.subLang || Date.now() - caughtUp < 10 * 60_000)
      return
    caughtUp = Date.now()
    for (const [key, c] of Object.entries(cached.value)) {
      const t = torrents.value.find(t => t.info_hash === c.hash)
      if (t && !isStream(t.output_folder) && !(await keptSubtitle(key)))
        await readyOffline(key)
    }
    for (const [key, path] of Object.entries(local.value)) {
      if (!(await keptSubtitle(key)))
        await readyOffline(key, fileName(path))
    }
  }

  /**
   * Delete the least recently played torrents once the cache is over budget.
   * Runs on the poll rather than before each add: it then also covers torrents
   * resumed from a previous session, downloads that outgrew their estimate, and
   * a disk that filled up behind our back.
   */
  async function evict() {
    const drop = planEviction(torrents.value, budget.value, watching.value, touched.value)
    if (!drop.length)
      return
    // `delete` (not `forget`) — the point is the bytes.
    await Promise.all(drop.map(id => torrentAction(id, 'delete').catch(() => {})))
  }

  /**
   * Mobile data or a metered hotspot, as Android sees it (`meteredNetwork`).
   * Always false where nothing can tell, so the setting below is a no-op on
   * desktop rather than a guess.
   */
  const metered = ref(false)

  /** Torrents `meter` stopped, so Wi-Fi coming back starts exactly those. */
  let held: number[] = []

  /**
   * Keep downloads off a metered connection when the user asked for that.
   *
   * It can only run while this page can run — off screen the process
   * is frozen the moment the last download pauses (that is what stops the data
   * from flowing at all, see Downloads.kt), so a phone that reaches Wi-Fi in
   * someone's pocket resumes when the app is next opened, not before. Waking up
   * on a network change needs a JobScheduler job on the Android side, and a
   * download that waited for you to open the app has cost nobody anything.
   */
  async function meter() {
    metered.value = meteredNetwork() ?? false
    const running = torrents.value
      .filter(t => ['downloading', 'checking'].includes(torrentStatus(t)))
      .map(t => t.id)

    const plan = planNetwork(running, watching.value, held, settings.wifiOnly && metered.value)
    held = plan.held
    if (!plan.pause.length && !plan.start.length)
      return

    await Promise.all([
      ...plan.pause.map(id => torrentAction(id, 'pause').catch(() => {})),
      ...plan.start.map(id => torrentAction(id, 'start').catch(() => {})),
    ])
    await refresh()
  }

  // The poll below is throttled to about once a minute once the app is off
  // screen, which is exactly where walking out of the house lands. This event
  // fires regardless of that, so the switch to mobile data costs seconds of data
  // rather than a minute of it.
  useEventListener(() => (navigator as unknown as { connection?: EventTarget }).connection ?? null, 'change', meter)

  const visibility = useDocumentVisibility()

  /**
   * Nothing worth asking about: the window is hidden and nothing is moving.
   * Minimised or on a TV with the screen off, that's the app's whole idle cost.
   *
   * Still downloading is a different matter — eviction runs off this poll, so a
   * hidden window that stopped ticking would let a background download fill the
   * disk with nobody watching it.
   */
  function dormant() {
    return visibility.value === 'hidden'
      && !torrents.value.some(t => ['downloading', 'checking'].includes(torrentStatus(t)))
  }

  // One poll for the whole app — the toolbar badge, the sidebar counts
  // and the page all read this list. It backs off while the engine is down so a
  // browser-only dev session isn't hammering a dead port twice a second.
  useIntervalFn(
    async () => {
      if (dormant())
        return
      if (fails > 5 && Date.now() - lastFail <= 10_000)
        return
      await refresh()
      await evict()
      await meter()
      await hold()
    },
    2000,
    { immediateCallback: true },
  )

  // Free space moves on its own (other apps, other users), so it's re-read
  // rather than tracked. Failure leaves `disk` null, which means no budget and
  // no eviction — that's also the browser-only dev case, where invoke throws.
  useIntervalFn(
    // The budget has to follow the storage folder: moved to another drive, it's
    // that drive's free space that decides what gets evicted.
    async () => {
      // Same reasoning as above, and the same exception: the budget eviction
      // works from has to stay current for as long as anything is downloading.
      if (dormant())
        return
      disk.value = await invoke<DiskSpace>('disk_space', { path: settings.downloadDir || null }).catch(() => null)
      // Rides along with the free-space poll: the cap belongs to the drive, so
      // it has to follow the storage folder from one to the other exactly as
      // the budget does. Only Android reports one.
      const volumes = storageVolumes()
      // No folder chosen means the engine's default, which sits on the volume
      // Android lists first — built-in storage.
      const drive = settings.downloadDir
        ? volumes?.find(v => v.path === settings.downloadDir)
        : volumes?.[0]
      fileLimit.value = drive?.maxFile || Number.POSITIVE_INFINITY
    },
    10_000,
    { immediateCallback: true },
  )

  /**
   * Is everything the player reads already on this device? A file of the
   * user's own is; a link never is, since the engine can't see one arrive and
   * it is the network for as long as it plays; and a torrent is once the last
   * byte of the file playing has landed.
   */
  function onDisk(p: NonNullable<typeof playing.value>) {
    if (p.id < 0)
      return !/^https?:/i.test(p.url)
    const have = torrents.value.find(t => t.id === p.id)?.stats?.file_progress?.[p.index] ?? 0
    return p.length > 0 && have >= p.length
  }

  /**
   * Start again what playback paused — unless only-on-Wi-Fi is holding
   * downloads back right now: starting them would spend the data the setting
   * exists to save, and `meter` would stop them again two seconds later anyway.
   */
  async function unpause(ids: number[]) {
    if (settings.wifiOnly && metered.value)
      held = [...new Set([...held, ...ids])]
    else
      await Promise.all(ids.map(id => torrentAction(id, 'start').catch(() => {})))
  }

  /**
   * Playback owns the downlink until what it plays is on the disk: every
   * other *download* pauses so the whole pipe goes to the film, and starts again
   * the moment its last byte lands (`hold`) — so the next episode is already
   * coming down by the time this one ends — or on `release`, whichever is first. The
   * engine fetches the file on screen first inside its own torrent too (see
   * `watched_file_first` in buffer.rs), so the rest of a season pack goes on
   * downloading behind it and never in front of it.
   *
   * Finished torrents keep seeding throughout — they cost no download
   * bandwidth, and `uploadLimit` already holds their upload down to a quarter
   * of the line while anyone is watching.
   */
  async function focus(started: Started) {
    const before = playing.value
    // The same torrent again — Try again, or the next episode of a season pack —
    // is not a change of film. Releasing it would pause it, or delete a stream
    // that is about to play, and what it was before the first of them is still
    // what it goes back to. A torrent the film before this paused was running
    // until it did.
    const same = before?.id === started.id
    const running = same ? before.running : started.running || !!paused?.includes(started.id)
    if (!same) {
      await release()
      const t = torrents.value.find(t => t.id === started.id)
      if (t)
        touched.value[t.info_hash] = Date.now()
    }
    playing.value = { id: started.id, index: started.index, length: started.length, url: started.url, running }
    // A Ventic that closes the player says nothing about it, it only stops
    // saying how far it is. Whatever that was is over by the next film here.
    if (lent.value && Date.now() - heard > 60_000)
      await giveBack()

    // Nothing to hold it for.
    if (onDisk(playing.value))
      return
    const others = torrents.value
      // 'checking' too: a torrent still pulling its metadata is competing already.
      .filter(t => !watching.value.includes(t.id) && ['downloading', 'checking'].includes(torrentStatus(t)))
      .map(t => t.id)
    // Added to what is held already: for the episode before this one, or for a
    // film on another device.
    paused = [...new Set([...paused ?? [], ...others])].filter(id => id !== started.id)
    await Promise.all(others.map(other => torrentAction(other, 'pause').catch(() => {})))
    await refresh()
  }

  /** Hand the downlink back the moment no film needs it any more — see `focus`. */
  async function hold() {
    if (!paused || [playing.value, lent.value].some(p => p && !onDisk(p)))
      return
    const restore = paused
    paused = null
    await unpause(restore)
    await refresh()
  }

  /**
   * The torrents `buffer` set a window on. Their folder says the same (`isStream`)
   * except for a film streamed from the download folder because no source said
   * how big it was — this is what still deletes that one on the way out.
   */
  const windowed = new Set<number>()

  /**
   * Give a streamed film its window: the settings' minutes, at this film's
   * bitrate, within what the drive can spare (`bufferWindow`). Called as it
   * starts and again once the player knows how long it runs — until then the
   * bitrate is a guess.
   */
  async function buffer(id: number, length: number, duration = 0) {
    windowed.add(id)
    const drive = await invoke<DiskSpace>('disk_space', { path: streamDir.value || null }).catch(() => null)
    const held = torrents.value.find(t => t.id === id)?.stats?.progress_bytes ?? 0
    const window = bufferWindow({
      length,
      duration,
      ahead: settings.bufferAhead * 60,
      behind: settings.bufferBehind * 60,
      free: drive ? drive.free + held : Number.POSITIVE_INFINITY,
    })
    // Refused only by a torrent that is gone, or by no backend at all — and
    // either way there is no download left to hold back.
    await invoke('stream_buffer', { id, ...window }).catch(() => {})
    // A stream is added paused (see `startTorrent`), so this is what starts it:
    // with the window already on, not a second before it.
    await torrentAction(id, 'start').catch(() => {})
  }

  /** Every title this torrent has been played as, watched to the end. */
  function watched(hash: string) {
    const titles = Object.entries(cached.value).filter(([, c]) => c.hash === hash)
    return !!titles.length && titles.every(([key]) => library.progress[key]?.watched)
  }

  /**
   * A film nobody is watching any more: its torrent goes back to what it was
   * (`planRelease`). One left half-way is kept either way: it is the next play's
   * head start.
   */
  async function settle(p: NonNullable<typeof playing.value>) {
    // Nothing to do to a link.
    const own = torrents.value.find(t => t.id === p.id)
    // By id for a windowed one: left within seconds of starting, it may not
    // have reached the list yet — and it is still a stream.
    const plan = (own || windowed.has(p.id)) && planRelease({
      stream: windowed.has(p.id) || isStream(own?.output_folder ?? ''),
      finished: !!own?.stats?.finished,
      running: p.running,
      watched: !!own && !settings.keepWatched && watched(own.info_hash),
    })
    windowed.delete(p.id)
    if (plan)
      await torrentAction(p.id, plan).catch(() => {})
  }

  /**
   * Leaving the player: the torrent it played is settled, unless another device
   * is reading from it, and what `focus` paused for it starts again.
   */
  async function release() {
    const p = playing.value
    playing.value = null
    if (!p)
      return
    if (p.id !== lent.value?.id)
      await settle(p)
    await hold()
    await refresh()
  }

  /**
   * The film playing here goes to another device, which reads it from this one:
   * it stays as it is, whatever is played here next, until `giveBack`. One at a
   * time, so whatever was cast before it is over.
   */
  async function lend() {
    const before = lent.value
    lent.value = playing.value
    heard = Date.now()
    if (before && before.id !== lent.value?.id)
      await settle(before)
  }

  /** That device says it is still watching. */
  function stillLent() {
    heard = Date.now()
  }

  /** The other device is done with it. */
  async function giveBack() {
    const film = lent.value
    lent.value = null
    // Nobody pressed anything else here since: leaving the player is all there is to it.
    if (!film || film === playing.value)
      return release()
    // On this screen by now. The player settles it when it closes, as what it
    // was before it was ever cast.
    if (film.id === playing.value?.id)
      playing.value = { ...playing.value, running: film.running }
    else
      await settle(film)
    await hold()
    await refresh()
  }

  /**
   * The next episode, coming down behind the one on screen so it plays off the
   * disk when this one ends. Through `start` with `keep`, like the Download
   * button, so the copy is filed under the episode and Next needs no search.
   *
   * Only once the film playing is on the disk itself: before that the new
   * torrent would be competing for the pipe `focus` cleared for it. And only
   * where a whole episode is something this device keeps — not under a stream,
   * not with everything set to stream or on a drive too small to keep films,
   * not on a network only-on-Wi-Fi is holding back. One already here, or one
   * the user attached from their own disk, needs nothing.
   *
   * True once there is nothing more to do — fetched, failed, or never going
   * to — so the caller stops asking; false while the answer may still change.
   */
  async function prefetch(key: string, options: Parameters<typeof startTorrent>[0]) {
    const p = playing.value
    const own = p && torrents.value.find(t => t.id === p.id)
    if (!settings.fetchNext || !key || !p || !own || windowed.has(p.id) || isStream(own.output_folder ?? ''))
      return true
    if (settings.playMode === 'stream' || room.value.drive < MIN_LIBRARY || cachedFor(key) || localFor(key))
      return true
    if (!onDisk(p) || (settings.wifiOnly && metered.value))
      return false
    const started = await start(key, options, true).catch(() => null)
    // The next file of the pack on screen: a download now as well as the film,
    // so leaving the player must not pause it the way it pauses what only the
    // play started (`planRelease`).
    if (started && started.id === playing.value?.id)
      playing.value = { ...playing.value, running: true }
    return true
  }

  /**
   * Seasons being fetched an episode at a time, by `showId:season`. Here and not
   * on the page, so leaving the page leaves the rest coming — and coming back
   * finds the button saying how far it got rather than offering to start again.
   */
  const seasons = ref<Record<string, { done: number, failed: number, total: number, running: boolean }>>({})

  /**
   * Download every episode of a season, through `start` with `keep` exactly as
   * the Download button does each one. One after another: each is a search of
   * every source, and a season's worth at once is a burst no addon thanks you
   * for. A pack the sources offer for the first is adopted for the rest
   * (`heldByName` in `startTorrent`), so a season that comes as one torrent is
   * one torrent here too.
   */
  async function fetchSeason(showId: string | number, season: number, episodes: number[], options: Pick<Parameters<typeof startTorrent>[0], 'imdbId' | 'named'>) {
    const job = `${showId}:${season}`
    if (seasons.value[job]?.running)
      return
    seasons.value[job] = { done: 0, failed: 0, total: episodes.length, running: true }
    const state = seasons.value[job]
    for (const episode of episodes) {
      await start(progressKey('tv', showId, season, episode), { ...options, season, episode }, true)
        .then(() => state.done++, () => state.failed++)
    }
    state.running = false
  }

  const filter = ref<FilterKey>('all')
  const query = ref('')

  const counts = computed(() => {
    const tally = { all: torrents.value.length, downloading: 0, done: 0, paused: 0, checking: 0, error: 0 }
    for (const t of torrents.value)
      tally[torrentStatus(t)]++
    return tally as Record<FilterKey, number>
  })

  /** What the badge shows: anything still working, done or not. */
  const active = computed(() => counts.value.downloading + counts.value.checking)

  const speed = computed(() => {
    const sum = (pick: (t: EngineTorrent) => number) => torrents.value.reduce((n, t) => n + pick(t), 0)
    return {
      down: sum(t => t.stats?.live?.download_speed.mbps ?? 0),
      up: sum(t => t.stats?.live?.upload_speed.mbps ?? 0),
    }
  })

  // --- Seeding -----------------------------------------------------------------
  // Downloading and never giving anything back is what gets swarms killed, so
  // finished torrents keep seeding — under a ceiling, because a saturated uplink
  // is felt everywhere else on the network.

  /** Best upload rate this line has ever managed, bytes/s. See `uploadLimit`. */
  const peakUp = useLocalStorage('ventic.peakUpload', 0)

  /**
   * Seeding runs unlimited for the first few minutes of a session so there's
   * something real to measure. It's paused for playback, which is the only time
   * the ceiling actually matters.
   *
   * One probe per launch, so a line that got faster is learned on the
   * next start. If that's too slow to adapt, re-probe on a timer while idle.
   */
  const probing = ref(true)
  useTimeoutFn(() => (probing.value = false), 5 * 60_000)

  watch(() => speed.value.up, up => (peakUp.value = Math.max(peakUp.value, up * 1024 ** 2)))

  // What the settings page asked for, in bytes/s. 0 there means "automatic".
  const MB = 1024 ** 2

  watch(
    () => [
      uploadLimit(peakUp.value, watching.value.length > 0, probing.value, settings.upLimit * MB),
      settings.downLimit > 0 ? settings.downLimit * MB : null,
    ] as const,
    ([up, down]) => setLimits(up, down),
    { immediate: true },
  )

  // New torrents land wherever storage says; the engine keeps the folder of the
  // ones it already holds.
  watch(() => settings.downloadDir, dir => setDownloadDir(dir), { immediate: true })

  // Searching only ever hits the sources the user configured, so the list has to
  // reach utils/torrents before the first search — hence `immediate`.
  watch(() => settings.activeSources, urls => setSources(urls), { immediate: true })
  watch(() => settings.quality, value => setQuality(value), { immediate: true })

  /**
   * What the sidebar rail and the filter box narrow the list to. Newest first:
   * the engine hands them back in the order they were added, and the one you
   * just started is the one you came here to look at. Sorting a column in the
   * table overrides this — it sorts what it's given, via its header accessors.
   */
  const list = computed(() => {
    const q = query.value.trim().toLowerCase()
    return torrents.value.filter(t =>
      (filter.value === 'all' || torrentStatus(t) === filter.value)
      && (!q || (t.name ?? t.info_hash).toLowerCase().includes(q)),
    // The id *is* the added-on order — the engine has no timestamp.
    ).sort((a, b) => b.id - a.id)
  })

  async function act(id: number, action: 'pause' | 'start' | 'forget' | 'delete') {
    await torrentAction(id, action)
    await refresh()
  }

  /**
   * Delete every torrent, files and all — the manual version of `evict`, for
   * when the disk is needed now. The refresh that follows lets `prune` drop the
   * play times and the offline copies along with them.
   */
  async function clearAll() {
    await Promise.all(torrents.value.map(t => torrentAction(t.id, 'delete').catch(() => {})))
    await refresh()
  }

  return {
    torrents,
    offline,
    loaded,
    refresh,
    filter,
    query,
    counts,
    active,
    speed,
    list,
    act,
    clearAll,
    disk,
    used,
    budget,
    fileLimit,
    room,
    fits,
    streamDir,
    cap,
    playing,
    focus,
    buffer,
    release,
    lend,
    stillLent,
    giveBack,
    prefetch,
    seasons,
    fetchSeason,
    metered,
    cachedFor,
    away,
    unpick,
    titleFor,
    localFor,
    setLocal,
    start,
    onDevice,
    keeps,
    catchUp,
  }
})
