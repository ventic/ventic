// Self-check for what playback does to the other downloads: `bun scripts/check-downloads.ts`.
//
// The one `check:*` that drives a store rather than a pure function, because
// the bug it holds was in the wiring and not in any one rule: closing the
// player paused the torrent it had played even when that was a download
// somebody was waiting on, and everything else stayed paused for the whole
// film. So this is the real `stores/downloads.ts` against a fake engine, with
// Nuxt's auto-imports handed in as globals the way `./i18n-stub` hands in `$t`,
// and its two-second poll run by hand.
import type { Started } from '../app/utils/torrents'
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { createPinia, defineStore, setActivePinia } from 'pinia'
import * as vue from 'vue'
import * as library from '../app/utils/library'
import * as shelf from '../app/utils/shelf'
import * as torrents from '../app/utils/torrents'
import './i18n-stub'

/** The store's own intervals, in the order it sets them up — the first is the poll. */
const intervals: Array<() => Promise<void>> = []
const visibility = vue.ref('visible')
const settings = vue.reactive({ playMode: 'auto', downloadDir: '', sources: [], activeSources: [], quality: '', wifiOnly: false, keepWatched: true, fetchNext: true, bufferAhead: 5, bufferBehind: 2, upLimit: 0, downLimit: 0, autoSubs: true, subLang: 'sl', subdlKey: '', subsourceKey: 'ss' })
/** Every download made ready for offline, by key and with what it would fetch — see utils/offline. */
const prepared: { key: string, lang?: string }[] = []
let metered: boolean | null = null

Object.assign(globalThis, vue, library, torrents, shelf, {
  defineStore,
  useLocalStorage: (_key: string, init: unknown) => vue.ref(init),
  useIntervalFn: (fn: () => Promise<void>) => intervals.push(fn),
  useEventListener: () => {},
  useDocumentVisibility: () => visibility,
  useTimeoutFn: () => {},
  meteredNetwork: () => metered,
  storageVolumes: () => null,
  useSettingsStore: () => settings,
  useLibraryStore: () => ({ progress: {}, remember: () => {} }),
  useRuntimeConfig: () => ({ public: { OPENSUBTITLES_API: 'os' } }),
  prepareOffline: async (job: { key: string, subtitles?: { lang: string } }) => {
    prepared.push({ key: job.key, lang: job.subtitles?.lang })
    return null
  },
  keptSubtitle: async () => undefined,
})

/** One torrent as the engine would list it: a file of 100 bytes per entry in `file_progress`. */
interface Fake { id: number, state: string, finished: boolean, file_progress: number[], files?: string[] }
const filesOf = (t: Fake) => (t.files ?? t.file_progress.map((_, i) => `file${i}.mkv`)).map(name => ({ name, length: 100, included: true }))
const engine = new Map<number, Fake>()

/** Whether anything outside this machine answers. */
let network = true

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input)
  if (!network && !url.startsWith('http://127.0.0.1') && !url.startsWith('http://localhost'))
    throw new TypeError('Failed to fetch')
  // A debrid source: every episode is a link it has resolved itself.
  if (url.startsWith('https://debrid.example/stream/'))
    return Response.json({ streams: [{ name: 'Debrid\n1080p', title: 'Show.S02E01.1080p.WEB-DL\n💾 2 GB', url: 'https://debrid.example/ep.mkv' }] })
  // An add, as `startTorrent` makes one: `hash7` becomes torrent 7.
  if (init?.method === 'POST' && /\/torrents\?overwrite/.test(url)) {
    const id = Number(String(init.body).match(/btih:hash(\d+)/)?.[1])
    const t = engine.get(id) ?? { id, state: 'live', finished: false, file_progress: [0] }
    engine.set(id, t)
    return Response.json({ id, details: { name: `torrent ${id}`, info_hash: `hash${id}`, files: filesOf(t) } })
  }
  const details = url.match(/\/torrents\/(\d+)$/)
  if (details) {
    const t = engine.get(Number(details[1]))
    return t ? Response.json({ id: t.id, info_hash: `hash${t.id}`, name: `torrent ${t.id}`, files: filesOf(t) }) : new Response('gone', { status: 404 })
  }
  const action = url.match(/\/torrents\/(\d+)\/(pause|start|delete)$/)
  if (action) {
    const t = engine.get(Number(action[1]))
    if (!t)
      return new Response('no such torrent', { status: 404 })
    if (action[2] === 'delete')
      engine.delete(t.id)
    else
      t.state = action[2] === 'pause' ? 'paused' : 'live'
    return Response.json({})
  }
  if (url.includes('/torrents?with_stats')) {
    return Response.json({
      torrents: [...engine.values()].map(t => ({
        id: t.id,
        info_hash: `hash${t.id}`,
        name: `torrent ${t.id}`,
        output_folder: '/downloads',
        stats: { state: t.state, error: null, finished: t.finished, progress_bytes: 0, total_bytes: 1, file_progress: t.file_progress, live: null },
      })),
    })
  }
  return Response.json({})
}) as typeof fetch

setActivePinia(createPinia())
const { useDownloadsStore } = await import('../app/stores/downloads')
const downloads = useDownloadsStore()

const poll = () => intervals[0]!()
const states = () => Object.fromEntries([...engine.values()].map(t => [t.id, t.state]))
/** A fresh engine holding these torrents, all downloading unless told otherwise. */
async function holding(...list: Array<number | Partial<Fake> & { id: number }>) {
  engine.clear()
  for (const t of list)
    engine.set(typeof t === 'number' ? t : t.id, { state: 'live', finished: false, file_progress: [0], ...typeof t === 'number' ? { id: t } : t })
  await poll()
}
/** What `watch.vue` hands `focus` once `startTorrent` has answered, and started it. */
function play(id: number, o: Partial<Started> = {}) {
  if (engine.has(id))
    engine.get(id)!.state = 'live'
  return downloads.focus({ id, index: 0, length: 100, url: '', running: false, hash: '', torrent: null, stream: false, ...o })
}
function arrive(id: number, file_progress: number[], finished = false) {
  Object.assign(engine.get(id)!, { file_progress, finished })
}

// --- Holding the downlink until the film is on the disk -----------------------

await holding(1, 2, 3)
await play(3)
assert.deepEqual(states(), { 1: 'paused', 2: 'paused', 3: 'live' }, 'the film gets the whole pipe')
await poll()
assert.deepEqual(states(), { 1: 'paused', 2: 'paused', 3: 'live' }, 'for as long as it is still arriving')
arrive(3, [100], true)
await poll()
assert.deepEqual(states(), { 1: 'live', 2: 'live', 3: 'live' }, 'and hands it back the moment it is on the disk, mid-film')
await downloads.release()
assert.deepEqual(states(), { 1: 'live', 2: 'live', 3: 'live' }, 'a finished film seeds on')

// Nothing to hold the pipe for at all: a finished episode in a pack that is
// still downloading, and a file of the user's own.
await holding(1, { id: 4, file_progress: [100, 0] })
await play(4, { running: true })
assert.deepEqual(states(), { 1: 'live', 4: 'live' }, 'a file already on the disk pauses nothing')
await downloads.release()
assert.deepEqual(states(), { 1: 'live', 4: 'live' }, 'nor is its pack paused on the way out')

await holding(1)
await play(-1, { url: '/films/Their.Own.Film.mkv', length: 0 })
assert.deepEqual(states(), { 1: 'live' }, 'a local file needs no network')
await downloads.release()

// A link can't be seen arriving, so it is the network for as long as it plays.
await holding(1, 2)
await play(-1, { url: 'https://debrid.example/film.mkv', length: 0 })
await poll()
assert.deepEqual(states(), { 1: 'paused', 2: 'paused' }, 'a link holds the pipe the whole time')
await downloads.release()
assert.deepEqual(states(), { 1: 'live', 2: 'live' }, 'and gives it back on the way out')

// --- Leaving the player -------------------------------------------------------

await holding(1, 2, 3)
await play(3)
await downloads.release()
assert.deepEqual(states(), { 1: 'live', 2: 'live', 3: 'paused' }, 'what the play started stops with it')

// The reported bug: playing one of the downloads themselves.
await holding(1, 2)
await play(1, { running: true })
await poll()
assert.deepEqual(states(), { 1: 'live', 2: 'paused' }, 'the download being watched keeps going')
await downloads.release()
assert.deepEqual(states(), { 1: 'live', 2: 'live' }, 'and closing the player leaves both downloading')

// --- On to the next episode ---------------------------------------------------

await holding(2, { id: 5, file_progress: [0, 0] })
await play(5, { running: true })
arrive(5, [100, 0])
await poll()
assert.deepEqual(states(), { 2: 'live', 5: 'live' }, 'episode 1 on the disk: the pipe is handed back')
await play(5, { index: 1, running: true })
assert.deepEqual(states(), { 2: 'paused', 5: 'live' }, 'episode 2 is still arriving: held again')
await downloads.release()
assert.deepEqual(states(), { 2: 'live', 5: 'live' }, 'and the pack keeps downloading after the player closes')

// Next episode — or Try again — while the first is still arriving: the hold
// carries on, and must not lose what it paused.
await holding(2, { id: 5, file_progress: [0, 0] })
await play(5, { running: true })
await play(5, { index: 1, running: true })
await poll()
assert.deepEqual(states(), { 2: 'paused', 5: 'live' }, 'still held for episode 2')
await downloads.release()
assert.deepEqual(states(), { 2: 'live', 5: 'live' }, 'and what it paused for episode 1 comes back')

// A pack only Play ever started stops again, however it reports itself by the
// second episode — `startTorrent` sees it running then, because Play started it.
await holding({ id: 5, file_progress: [0, 0] })
await play(5)
await play(5, { index: 1, running: true })
await downloads.release()
assert.deepEqual(states(), { 5: 'paused' }, 'what it was before the first episode is what it goes back to')

// The next episode in a torrent the last film held back: `startTorrent` found it
// paused, but only because playback paused it.
await holding(1, 6)
await play(6)
await play(1)
await downloads.release()
assert.deepEqual(states(), { 1: 'live', 6: 'paused' }, 'running until the last film paused it, so it goes on running')

// Arriving with the window hidden: the poll is what hands the pipe back.
await holding(1, 3)
await play(3)
await poll()
arrive(3, [100], true)
visibility.value = 'hidden'
await poll()
assert.deepEqual(states(), { 1: 'live', 3: 'live' }, 'handed back with nobody looking')
visibility.value = 'visible'
await downloads.release()

// --- The next episode, behind this one ------------------------------------------

/** What `watch.vue` asks for at 80%: episode 2 of show 9, here by magnet so no source is searched. */
const nextUp = (hash = 'hash7') => downloads.prefetch('tv:9:1:2', { magnet: `magnet:?xt=urn:btih:${hash}`, season: 1, episode: 2 })

await holding(1)
await play(1)
assert.equal(await nextUp(), false, 'not while this one is still arriving: it would share the pipe')
assert.ok(!engine.has(7), 'and nothing was added')
arrive(1, [100], true)
await poll()
assert.equal(await nextUp(), true)
assert.equal(engine.get(7)?.state, 'live', 'on the disk, so the next one starts coming down')
assert.deepEqual(downloads.cachedFor('tv:9:1:2'), { hash: 'hash7', file: 0 }, 'filed under the episode, so Next plays it with no search')
// A download is for watching later, perhaps with no network: its pages,
// pictures and subtitles are fetched as it is added, in the language Ventic
// picks subtitles in. A play is not a download and fetches none of it.
assert.deepEqual(prepared, [{ key: 'tv:9:1:2', lang: 'sl' }])
assert.ok(downloads.keeps('tv:9'), 'its TMDB pages are kept from now on')
assert.ok(shelf.offlineTitles.keeps('tv:9'), 'which is what `tmdb` asks')
// So is a film of the user's own, pointed at on this disk: it plays with no
// network, so offline has to list it and its page has to open.
prepared.length = 0
downloads.setLocal('movie:10331', 'D:\\films\\Night.of.the.Living.Dead.1968.mkv')
assert.deepEqual(prepared, [{ key: 'movie:10331', lang: 'sl' }], 'its pages, pictures and subtitles are fetched as it is filed')
assert.ok(downloads.keeps('movie:10331') && downloads.onDevice.has('movie:10331'), 'and it counts as on this device')
downloads.setLocal('movie:10331', '')
assert.ok(!downloads.keeps('movie:10331') && !downloads.onDevice.has('movie:10331'), 'until it is forgotten')
assert.equal(prepared.length, 1, 'which fetches nothing')
// Its pictures come past the HTTP cache: the title page's <img> cached them
// without TMDB's CORS header, and a fetch of that copy fails.
let picture: RequestInit | undefined
await shelf.keepImage('/backdrop.jpg', 'https://image.tmdb.org/t/p/w1280/backdrop.jpg', (async (_: unknown, init?: RequestInit) => {
  picture = init
  return new Response(null, { status: 404 })
}) as typeof fetch)
assert.equal(picture?.cache, 'reload', 'a picture kept for offline is fetched past the cache')
// Offline is TMDB not answering at all, whatever `navigator.onLine` says — an
// always-on VPN kept that true on a phone with Wi-Fi and data off — and back
// is TMDB answering past the HTTP cache, which answered with no network and
// flipped a phone's offline lists back to pages that couldn't load.
const { tmdb } = await import('../app/utils/tmdb')
let answer = (): Promise<unknown> => Promise.reject(Object.assign(new Error('Not Found'), { response: { status: 404 } }))
let limit: number | undefined
Object.assign(globalThis, {
  tmdbLanguage: () => 'en-US',
  $fetch: (_: string, options: { timeout?: number }) => {
    limit = options.timeout
    return answer()
  },
})
await tmdb('/configuration').catch(() => {})
assert.equal(shelf.online.value, true, 'a 404 is TMDB answering')
assert.ok(limit && limit <= 20_000, 'a TMDB that never answers is given up on, or the page waits for minutes with nothing said')
answer = () => Promise.reject(new Error('<no response> Failed to fetch'))
await tmdb('/configuration').catch(() => {})
assert.equal(shelf.online.value, true, 'one request lost, and TMDB there when asked again: nobody is offline')
network = false
await tmdb('/configuration').catch(() => {})
assert.equal(shelf.online.value, false, 'no answer at all is offline')
answer = async () => ({})
await tmdb('/configuration')
assert.equal(shelf.online.value, false, 'an answer the cache could have given is not back')
let probe: RequestInit | undefined
function probing(ok: boolean) {
  return (async (_: unknown, init?: RequestInit) => {
    probe = init
    return ok ? new Response() : Promise.reject(new TypeError('Failed to fetch'))
  }) as typeof fetch
}
await shelf.reachable(probing(false))
assert.equal(shelf.online.value, false)
await shelf.reachable(probing(true))
assert.equal(shelf.online.value, true, 'one past the cache is')
assert.equal(probe?.cache, 'no-store')
assert.ok(probe?.signal, 'and not waited on for ever: a network that blocks TMDB may say nothing at all')
network = true
// A network that answers everything but TMDB is one that blocks it, and calling
// that offline sends the user looking for a fault their connection hasn't got.
let hosts: string[] = []
const blocking = (async (url: string) => {
  hosts.push(new URL(url).host)
  return url.includes('themoviedb') ? Promise.reject(new TypeError('Failed to fetch')) : new Response()
}) as typeof fetch
await Promise.all([shelf.unanswered(blocking), shelf.unanswered(blocking)])
assert.deepEqual([shelf.online.value, shelf.blocked.value], [false, true], 'TMDB is out of reach, the internet is not')
assert.deepEqual(hosts, ['api.themoviedb.org', 'raw.githubusercontent.com'], 'each asked once, however many requests of a page failed')
hosts = []
await shelf.reachable(blocking)
assert.deepEqual([shelf.blocked.value, hosts], [true, ['api.themoviedb.org']], 'and after that only TMDB is asked, every half minute')
await shelf.reachable(probing(true))
assert.deepEqual([shelf.online.value, shelf.blocked.value], [true, false], 'until it answers')
await shelf.unanswered(probing(false))
assert.deepEqual([shelf.online.value, shelf.blocked.value], [false, false], 'nothing answering is offline, as it says')
await shelf.reachable(probing(true))
await poll()
assert.equal(await nextUp(), true, 'and asked again, it is already here')
assert.ok(downloads.onDevice.has('tv:9'), 'on the device, so offline mode lists the show')
assert.ok(!downloads.keeps('movie:404'), 'and nothing else is kept')
await downloads.release()
assert.deepEqual(states(), { 1: 'live', 7: 'live' }, 'leaving the player leaves it downloading')

// The next episode is in the pack on screen: the play started that pack, so
// leaving would pause it — and the episode asked for with it.
await holding({ id: 5, file_progress: [100, 0], files: ['Show.S01E01.mkv', 'Show.S01E02.mkv'] })
await play(5)
assert.equal(await nextUp('hash5'), true)
await downloads.release()
assert.deepEqual(states(), { 5: 'live' }, 'the pack keeps downloading the episode it was asked for')

// Every reason not to.
for (const [why, set, undo] of [
  ['switched off', () => (settings.fetchNext = false), () => (settings.fetchNext = true)],
  ['a device that streams everything', () => (settings.playMode = 'stream'), () => (settings.playMode = 'auto')],
] as const) {
  await holding({ id: 1, file_progress: [100], finished: true })
  await play(1)
  set()
  assert.equal(await nextUp(), true, `${why}: settled, so nobody asks again`)
  assert.ok(!engine.has(7), `${why}: nothing added`)
  undo()
  await downloads.release()
}

await holding({ id: 1, file_progress: [100], finished: true })
await play(1, { stream: true })
await downloads.buffer(1, 100)
assert.equal(await nextUp(), true, 'under a stream: this device does not keep episodes')
assert.ok(!engine.has(7))
await downloads.release()

// Only on Wi-Fi, on mobile data: not now, but maybe later.
settings.wifiOnly = true
metered = true
await holding({ id: 1, file_progress: [100], finished: true })
await play(1)
await poll()
assert.equal(await nextUp(), false, 'held back for Wi-Fi, and worth asking again')
assert.ok(!engine.has(7))
metered = null
await poll()
assert.equal(await nextUp(), true, 'and fetched once Wi-Fi is back')
assert.ok(engine.has(7))
settings.wifiOnly = false
await downloads.release()

// --- A whole season ------------------------------------------------------------

// No sources here, so every episode fails its search — which is the case worth
// holding: each is counted, none stops the rest, and the job ends.
await holding()
const asked = downloads.fetchSeason(9, 2, [1, 2, 3], { imdbId: 'tt0000009' })
await downloads.fetchSeason(9, 2, [1, 2, 3], { imdbId: 'tt0000009' })
assert.equal(downloads.seasons['9:2']?.running, true, 'a second press while it runs starts nothing')
await asked
assert.deepEqual(downloads.seasons['9:2'], { done: 0, failed: 3, total: 3, running: false }, 'every episode tried, each failure counted')

// A source that only hands out links has nothing for the engine to keep. Counted
// done, the button said "In downloads" over an empty page.
torrents.setSources(['https://debrid.example'])
await assert.rejects(downloads.start('tv:9:3:1', { imdbId: 'tt0000009', season: 3, episode: 1 }, true), /only as a link/, 'Download refuses a link')
await downloads.fetchSeason(9, 3, [1, 2], { imdbId: 'tt0000009' })
assert.deepEqual(downloads.seasons['9:3'], { done: 0, failed: 2, total: 2, running: false }, 'and a season of links is two failures, not two downloads')
const linked = await downloads.start('tv:9:3:1', { imdbId: 'tt0000009', season: 3, episode: 1 })
assert.equal(linked.url, 'https://debrid.example/ep.mkv', 'while Play still plays the link')
torrents.setSources([])

// --- A film on a television ----------------------------------------------------

// The real store again, for the two things it does to this one. It hears that the
// set has stopped, and that is the end of the film it put there — not of the one
// playing here by then, and not while the next is on its way to the same set.
const saved: number[] = []
const served: boolean[] = []
let says = 'PLAYING'
Object.assign(globalThis, {
  useIntervalFn: (fn: () => Promise<void>) => {
    intervals.push(fn)
    return { pause: () => {}, resume: () => {} }
  },
  useLibraryStore: () => ({ record: (_media: unknown, _s: number, _e: number, at: number) => saved.push(at) }),
  useDownloadsStore,
  shareEngine: async (on: boolean) => served.push(on),
  televisionStatus: async () => ({ state: says, failed: false, position: 0, duration: 0 }),
})
const { useTelevisionStore } = await import('../app/stores/television')
const television = useTelevisionStore()
const second = intervals.at(-1)!
/** Long enough to have been asked twice, which is what it takes to be believed. */
async function sixSeconds() {
  for (let i = 0; i < 6; i++) {
    second()
    await new Promise(resolve => setTimeout(resolve))
  }
}
const set = { name: 'TV', address: '10.0.0.9', tv: { udn: 'uuid:1', control: 'http://10.0.0.9/c' } }
const film = { kind: 'movie', id: '5', season: 0, episode: 0, title: 'Film', position: 100, duration: 5400 }

await holding(1)
await play(1)
await downloads.lend()
television.start(set, film)
says = 'STOPPED'
await sixSeconds()
assert.equal(television.film, null, 'stopped on the set')
assert.deepEqual(served, [false], 'so nothing is served any more')
assert.equal(states()[1], 'paused', 'and the download the play started is let go')
assert.equal(saved.at(-1), 106, 'with the place it had got to')

// Left there, and another film started here: a stream, which release deletes.
says = 'PLAYING'
await holding({ id: 1, file_progress: [100], finished: true }, 2)
await play(1)
await downloads.lend()
television.start(set, film)
await play(2, { stream: true })
await downloads.buffer(2, 100)
says = 'STOPPED'
await sixSeconds()
assert.equal(television.film, null)
assert.equal(states()[2], 'live', 'the film playing here goes on playing')
await downloads.release()

// The next episode, sent to a set that says it has stopped for as long as it loads.
served.length = 0
await holding(1)
await play(1)
await downloads.lend()
television.start(set, film)
await television.send(sixSeconds)
assert.ok(television.film, 'being sent another film is not the end of this one')
assert.deepEqual(served, [], 'and what the new one is read from stays up')
await sixSeconds()
assert.equal(television.film, null, 'one that never arrived is heard about as ever')
await downloads.release()

// The reported way round: a film still arriving is cast, and something else is
// played here meanwhile. The set reads the first one from this device, and it
// used to be paused with the player it had left — or deleted, had it been a
// stream — so the television stood still.
await holding(1, 2, 3)
await play(1)
await downloads.lend()
await downloads.release()
assert.deepEqual(states(), { 1: 'live', 2: 'paused', 3: 'paused' }, 'leaving the player leaves the cast its film and its downlink')
await play(2)
assert.deepEqual(states(), { 1: 'live', 2: 'live', 3: 'paused' }, 'and so does a film started here')
arrive(2, [100], true)
await poll()
assert.equal(states()[3], 'paused', 'held for the one still arriving, whichever screen it is on')
await downloads.release()
assert.deepEqual(states(), { 1: 'live', 2: 'live', 3: 'paused' })
await downloads.giveBack()
assert.deepEqual(states(), { 1: 'paused', 2: 'live', 3: 'live' }, 'the cast over: what the play started stops, and the rest goes on')

// A stream is deleted by whoever is the last to need it.
await holding(1, 2)
await play(1, { stream: true })
await downloads.buffer(1, 100)
await downloads.lend()
await play(2, { stream: true })
await downloads.buffer(2, 100)
await downloads.release()
assert.deepEqual(states(), { 1: 'live' }, 'the stream played here is gone, the one on the television is not')
await downloads.giveBack()
assert.deepEqual(states(), {})

// The same film on both.
await holding(1)
await play(1)
await downloads.lend()
await play(1, { running: true })
await downloads.giveBack()
assert.equal(states()[1], 'live', 'still being watched here')
await downloads.release()
assert.equal(states()[1], 'paused', 'and then it goes back to what it was before either')

// Another film sent to the same device ends the first.
await holding(1, 2)
await play(1)
await downloads.lend()
await play(2)
await downloads.lend()
assert.deepEqual(states(), { 1: 'paused', 2: 'live' })
await downloads.giveBack()

// A Ventic that closed the player only stops saying how far it is. Heard from
// a moment ago it is still watching, and after a minute of silence it isn't.
const now = Date.now
await holding(1, 2, 3)
await play(1)
await downloads.lend()
Date.now = () => now() + 50_000
downloads.stillLent()
Date.now = () => now() + 100_000
await play(2)
assert.equal(states()[1], 'live', 'heard from fifty seconds ago')
Date.now = () => now() + 200_000
await play(3)
assert.deepEqual(states(), { 1: 'paused', 2: 'paused', 3: 'live' }, 'and by the next film, over')
Date.now = now
await downloads.release()

// --- A drive that isn't plugged in ------------------------------------------
// The engine starts without what is on it, and the page drops what the engine
// doesn't hold — so one such start cost every film there its place for good.
let away: { hash: string, folder: string }[] = []
Object.assign(globalThis, { window: { __TAURI_INTERNALS__: { invoke: async (command: string) => {
  if (command === 'downloads_away')
    return away
  throw new Error(command)
} } } })
await holding(1, 2)
for (const id of [1, 2])
  await downloads.start(`movie:${id}`, { magnet: `magnet:?xt=urn:btih:hash${id}` })
assert.ok(downloads.cachedFor('movie:1') && downloads.cachedFor('movie:2'))
away = [{ hash: 'hash1', folder: '/run/media/ana/USB' }]
engine.delete(1)
engine.delete(2)
await poll()
assert.equal(downloads.cachedFor('movie:1'), null, 'nothing to play while its drive is away')
assert.equal(downloads.cachedFor('movie:2'), null)
assert.equal(downloads.away.length, 1, 'which the downloads page says')
away = []
engine.set(1, { id: 1, state: 'live', finished: true, file_progress: [100] })
engine.set(2, { id: 2, state: 'live', finished: true, file_progress: [100] })
await poll()
assert.equal(downloads.cachedFor('movie:1')?.hash, 'hash1', 'and with it back, this is still that film')
assert.equal(downloads.cachedFor('movie:2'), null, 'one deleted is forgotten as ever')
assert.match(readFileSync('src-tauri/src/lib.rs', 'utf8'), /away::note\(&session_dir, &api\);[\s\S]*TcpListener::bind_tcp/, 'known before the engine answers anybody')
assert.match(readFileSync('src-tauri/src/lib.rs', 'utf8'), /_ = away::back\(\) => \{\}/, 'and the drive coming back starts it over')
assert.match(readFileSync('app/pages/downloads.vue', 'utf8'), /downloads\.away/)

console.log('downloads: ok')
