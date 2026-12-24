/**
 * What has to outlive a launch and stay out of backup files: subtitle files, the
 * one chosen for each episode, and — for titles downloaded to watch without a
 * network — their TMDB pages and pictures. IndexedDB rather than localStorage,
 * which is a few MB for the whole app and goes into every backup and the sync.
 * Where there is none (the check scripts) or it fails, nothing is kept and
 * nothing breaks.
 *
 * ponytail: never pruned. A subtitle is ~100 KB and a title's pages and pictures
 * a few hundred — a thousand of either is a few hundred MB. Drop the oldest when
 * a TV box's few GB make that matter.
 */
import { ref, shallowReactive, watch } from 'vue'
import { SUPPORTERS_URL } from './supporters'

const SHELVES = ['files', 'chosen', 'tmdb', 'images'] as const
export type Shelf = typeof SHELVES[number]

let db: Promise<IDBDatabase> | undefined

export function onShelf<T>(shelf: Shelf, mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  if (!globalThis.indexedDB)
    return Promise.resolve(undefined)
  db ??= new Promise((resolve, reject) => {
    const open = indexedDB.open('ventic-offline', 1)
    open.onupgradeneeded = () => SHELVES.forEach(name => open.result.createObjectStore(name))
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  return db.then(d => new Promise<T | undefined>(resolve => {
    const request = use(d.transaction(shelf, mode).objectStore(shelf))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(undefined)
  })).catch(() => undefined)
}

export function shelved<T>(shelf: Shelf, key: string) {
  return onShelf<T>(shelf, 'readonly', store => store.get(key))
}

export function shelve(shelf: Shelf, key: string, value: unknown) {
  return onShelf(shelf, 'readwrite', store => store.put(value, key))
}

/**
 * Whether there is a network: `navigator.onLine`, kept current — and false
 * besides from TMDB not answering at all (`tmdb`) until it does (`reachable`),
 * because the device can say yes with no way out: a Wi-Fi with none, or an
 * always-on VPN with nothing under it, which kept a phone with Wi-Fi and data
 * off "online".
 */
export const online = ref(globalThis.navigator?.onLine ?? true)

/** How many times the network has come back, for a picture that failed without it (MediaPoster) to know it is worth another try. */
export const returns = ref(0)
watch(online, up => up && returns.value++, { flush: 'sync' })

/**
 * Not online, and the network isn't why: something else answers and TMDB
 * doesn't, which is a provider or a DNS filter blocking it. What the app can
 * show is the same either way, but told "you're offline" with a working
 * connection, the user looks for a fault that isn't there (see OfflineBanner).
 */
export const blocked = ref(false)

globalThis.addEventListener?.('online', () => (online.value = true))
globalThis.addEventListener?.('offline', () => (online.value = blocked.value = false))

/**
 * Any answer at all from TMDB, past the HTTP cache — which answers the pages
 * seen before with no network, so `tmdb` succeeding proves nothing. Opaque,
 * because that needs no key; and not waited on for long, because a network that
 * blocks it often says nothing rather than no.
 */
function tmdbAnswers(get: typeof fetch) {
  return get('https://api.themoviedb.org/3/configuration', { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(5000) })
    .then(() => true, () => false)
}

let asking: Promise<void> | null = null

/**
 * A request TMDB gave no answer to. It is asked again before that counts as
 * offline: one dropped connection used to put every page on its offline list
 * until the next look, half a minute later. Asked once, not by every row of a
 * page whose requests all failed.
 */
export function unanswered(get: typeof fetch = fetch) {
  if (!online.value)
    return Promise.resolve()
  return asking ??= tmdbAnswers(get).then(async yes => {
    if (yes)
      return
    online.value = false
    await elsewhere(get)
  }).finally(() => (asking = null))
}

/** Back online once TMDB answers. */
export async function reachable(get: typeof fetch = fetch) {
  if (!(await tmdbAnswers(get)))
    return elsewhere(get)
  online.value = true
  blocked.value = false
}

/**
 * Whether anything answers at all, asked of an address the app reads anyway
 * (the supporter list) and nothing new. Not again once it has: a blocked TMDB
 * stays blocked for the evening, and this would be asked every half minute.
 */
async function elsewhere(get: typeof fetch) {
  if (!blocked.value)
    await get(SUPPORTERS_URL, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(5000) }).then(() => (blocked.value = !online.value), () => {})
}

/**
 * Whether a title's TMDB pages are kept for offline, by `type:id` — the
 * downloads store's to answer (`keeps`), which it registers here so `tmdb`
 * can ask without importing a store that imports it.
 */
export const offlineTitles = { keeps: (_title: string) => false }

/** Saved pictures, TMDB image path -> object URL. What `posterUrl` and the rest hand out first. */
export const images = shallowReactive(new Map<string, string>())

/** Every saved picture to hand, once at startup — the URL helpers can't wait on a database. */
export async function loadImages() {
  const [paths, blobs] = await Promise.all([
    onShelf<IDBValidKey[]>('images', 'readonly', store => store.getAllKeys()),
    onShelf<Blob[]>('images', 'readonly', store => store.getAll()),
  ])
  paths?.forEach((path, i) => blobs?.[i] && !images.has(String(path)) && images.set(String(path), URL.createObjectURL(blobs[i]!)))
}

/** Save one picture under its TMDB path, whatever size it was fetched at. */
export async function keepImage(path: string, url: string, get: typeof fetch = fetch) {
  if (images.has(path))
    return
  // Past the HTTP cache: TMDB sends its CORS header only to a request with an
  // Origin, and without a `Vary`, so the copy an <img> on the title page just
  // cached has none — and this fetch, of the same backdrop, failed on it.
  const res = await get(url, { cache: 'reload' }).catch(() => null)
  if (!res?.ok)
    return
  const blob = await res.blob()
  await shelve('images', path, blob)
  images.set(path, URL.createObjectURL(blob))
}
