/**
 * Finding something to play, and handing it to the local torrent engine.
 *
 * The app indexes nothing and ships with no sources: this file searches only
 * the servers a user has added by hand. A source is a URL that answers
 * `GET {base}/stream/{movie|series}/{imdbId}.json` with a `streams` array — an
 * open, documented protocol with several independent implementations, so what
 * a given source returns is between its operator and the user who added it.
 *
 * A list of URLs, not a plugin runtime. The protocol is plain HTTP
 * and JSON, so a source needs no sandbox, no manifest, and runs no code of
 * ours — the fan-out below is the entire "plugin system".
 */
import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
import { deviceCodecs, hasNativePlayer } from './htmlvideo'
// Explicit, not auto-imported: the check script loads this file outside Nuxt.
import { parseKey, progressKey } from './library'
import { hostOf, plainly } from './plainly'

/**
 * Sources to search, in the order they were added. Empty until the user adds
 * one; the settings store pushes the list on change, the same way it pushes
 * the download folder to `setDownloadDir`.
 */
let sources: string[] = []

// A function, not a constant: it is built when this module loads, before `$t`
// has a locale to read — see SECTIONS in the settings store.
export const NO_SOURCES = () => $t('No sources configured. Add one in Settings → Sources.')

export function setSources(urls: string[]) {
  // The same rule the settings box applies, so a source saved before that rule
  // learned a shape (`…/configure`) works without being added again.
  sources = urls.map(normalizeSource).filter(Boolean)
}

/**
 * The same list, for the subtitle search. One addon protocol serves `/stream/`
 * and `/subtitles/` off the same base, so an addon the user already trusts for
 * releases is asked about subtitles too — still nothing this app added itself.
 */
export function configuredSources() {
  return sources
}

/**
 * What a user actually has on the clipboard — or what arrived on a `ventic://`
 * link — turned into a base URL we can append `/stream/…` to. Nobody copies a
 * bare origin: an addon hands out a scheme link or a `…/manifest.json` URL, and
 * a configured one carries its settings in the path
 * (`https://host/opt=a,b/manifest.json`), which is part of the base and has to
 * survive. A configurable addon's settings page ends in `/configure` instead,
 * and its address bar is what gets copied once the settings are right. A bare
 * host is taken as https, which is the form someone typing it from memory
 * produces.
 *
 * Returns '' for anything that isn't a URL, so the caller can say so.
 */
export function normalizeSource(input: string): string {
  // `ventic://` is our own deep link, `stremio://` is what addon pages
  // already publish; both name an https server in the same shape.
  const typed = input.trim().replace(/^(?:ventic|stremio):\/\//i, 'https://')

  // A bare host is what people actually have in front of them, and typing
  // "https://" on a TV keyboard costs eight presses of a d-pad. https is the
  // only scheme this accepts anyway, so assume it rather than refuse the input.
  const url = (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`)
    .replace(/\/(?:manifest\.json|configure)(?:[?#].*)?$/i, '')
    .replace(/\/+$/, '')

  return httpUrl(url)
}

/**
 * `value` if it is an http(s) address, '' if it is not — the one test the three
 * places that take an address off somebody else all have to agree on.
 *
 * Whitespace anywhere disqualifies it, not just a host that starts plausibly:
 * "not a url at all" passed a test that only looked as far as the first word,
 * and was added to the source list as `https://not a url at all`. Every search
 * then failed with a message about a source rather than about what was typed,
 * which is the hardest kind of complaint to answer. A real URL escapes its
 * spaces.
 *
 * http(s) and nothing else, because a playlist and a WebDAV folder are both
 * fetched through Rust: `file://` or `javascript:` here would be asking it to
 * open something else entirely.
 */
export function httpUrl(value: string): string {
  const url = value.trim()
  return /^https?:\/\/[^\s/]+(?:\/\S*)?$/i.test(url) ? url : ''
}

/** Public trackers, so a magnet without any of its own still finds peers fast. */
const TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://open.tracker.cl:1337/announce',
]

/**
 * Streaming preference, best first. 1080p is the sweet spot; 4k needs more
 * bandwidth than most connections give a torrent, so it sits below 720p.
 */
const QUALITY_ORDER = ['1080p', '720p', '2160p', '480p']

/** Sources label one tier "4k" or "2160p". Nothing past here should have to know. */
function tier(quality: string) {
  const q = quality.toLowerCase()
  return q.startsWith('4k') ? '2160p' : QUALITY_ORDER.find(t => q.startsWith(t)) ?? ''
}

/**
 * The tiers, best first, with whatever the user asked for moved to the front.
 *
 * Held rather than worked out in `rank`, which is called twice per comparison
 * inside a sort of everything a search returned — that was a fresh array each
 * time, for an answer that only changes when the setting does.
 */
let order: readonly string[] = QUALITY_ORDER

/**
 * The tier to try first, '' for "whatever streams best". Pushed in rather than
 * read out of a store, the same as `setSources`: the `check:*` scripts reach
 * this file with no Nuxt around it.
 *
 * A preference moves one tier to the front and leaves the rest as they were. It
 * is an order and not a filter, which is the whole fallback: a tier with nothing
 * live in it has nothing to rank, so the next one down wins on its own.
 */
export function setQuality(value: string) {
  const want = tier(value)
  order = want ? [want, ...QUALITY_ORDER.filter(q => q !== want)] : QUALITY_ORDER
}

/** The choices offered under Settings → Sources. */
export const QUALITIES: { value: string, title: () => string }[] = [
  { value: '', title: () => $t('Automatic') },
  { value: '720p', title: () => $t('720p') },
  { value: '1080p', title: () => $t('1080p') },
  { value: '2160p', title: () => $t('4K') },
]

/**
 * Past this a release is a remux or a needlessly fat encode: the same picture
 * at several times the bitrate, which is bandwidth a torrent stream doesn't
 * have. A 1080p feature is done in ~3 GB, so the 12 GB copy of it stops
 * outranking the small one just because it has more seeders.
 */
const SWEET_BYTES: Record<string, number> = {
  '1080p': 6 * 1024 ** 3,
  '720p': 3 * 1024 ** 3,
  '2160p': 20 * 1024 ** 3,
  '480p': 2 * 1024 ** 3,
}

/**
 * The other end of `SWEET_BYTES`, and the one the label lies about: a copy this
 * much lighter than the rest of its own tier is 1080p by pixel count and by
 * nothing else — same frame size, a third of the bits, and it looks it.
 *
 * No bitrate-per-minute table, because every release in the list is the same
 * film: the other copies of it are the yardstick. That needs no runtime plumbed
 * in, never goes stale as encoders improve, and reads a 25-minute episode and a
 * three-hour feature alike.
 */
const STARVED = 0.5
/** Fewer copies than this in a tier and there is no "normal" to be under. */
const SAMPLE = 4
/** Enough of a swarm to stream from. Under it a tier is a promise, not a copy. */
const THIN = 5

/** Remuxes stream badly on anything but a LAN — a 60 GB movie never keeps up. */
const MAX_BYTES = 25 * 1024 ** 3

/** What this app counts as a film — the containers mpv and ExoPlayer both open. */
export const VIDEO_EXTENSIONS = ['mkv', 'mp4', 'webm', 'avi', 'mov', 'm4v', 'ts', 'm2ts', 'flv', 'wmv']

const VIDEO_EXT = new RegExp(`\\.(?:${VIDEO_EXTENSIONS.join('|')})$`, 'i')
/**
 * A link to a file or an HLS playlist — at the end of the path, or of a proxy's
 * percent-encoded target (`/proxy/stream?d=…%2Ffilm.mp4&api_password=…`).
 */
const MEDIA_URL = new RegExp(`\\.(?:${VIDEO_EXTENSIONS.join('|')}|m3u8)(?=$|[?&#%])`, 'i')

/**
 * Text subtitles only. VobSub (`.sub` + `.idx`) is a pair of files mpv can only
 * pair up on a local disk, and it's one http URL each here — a picker entry that
 * could never play is worse than no entry.
 */
const SUBTITLE_EXT = /\.(?:srt|ass|ssa|vtt)$/i

/**
 * Subtitles burned into the picture, and the name says so. That is the film
 * with somebody else's language over it for two hours, which no subtitle
 * setting can take off — so it ranks behind every copy without, at any
 * resolution, and is played only when there is nothing else.
 * The CJK ones are how Chinese groups say it: embedded, hard subtitles, and
 * "Chinese subs", which in a release name means painted on.
 */
const HARDSUB = /\bhc\b|\bhc-?subs?\b|\bhard-?(?:subs?|coded)\b|\bkor-?subs?\b|内嵌|硬字幕|中字/i

/**
 * Captured off a player rather than downloaded from the service. Usually a fine
 * picture, but it is where burned-in subtitles come from *unannounced*: the
 * best-seeded 1080p of Clayface was a WEBRip with Chinese painted over it and
 * nothing in its name to say so, beside a WEB-DL — the service's own file —
 * with nearly as many peers. Only a tiebreak, and only between healthy swarms.
 */
const CAPTURE = /\bweb-?rip\b|\bhd-?rip\b/i

/** Never worth playing, however many seeders it has. */
const JUNK = /\b(?:cam|hdcam|ts|hdts|telesync|telecine|scr|screener|r5)\b/i

/**
 * The first token in a release name that can only be a technical detail, which
 * is therefore where the title stops (`parseRelease`). Year, season/episode,
 * resolution, source, codec, audio — in roughly the order they actually turn up.
 * Two of them are also how `toRelease` tells a release name from a field.
 *
 * Deliberately short. Every extra word is a chance to cut a real title in half,
 * and a name almost always reaches one of the first three before anything else.
 */
const DETAIL = /\b(?:(?:19|20)\d{2}|s\d{1,2}(?:[\s.,_-]*e\d{1,3})?|\d{1,2}x\d{2}|\d{3,4}p|4k|uhd|bluray|blu-ray|bdrip|brrip|dvdrip|web-?dl|web-?rip|hdtv|hdrip|remux|amzn|dsnp|atvp|x26[45]|h\.?26[45]|hevc|avc|xvid|divx|aac|ac3|eac3|ddp?\d|truehd|atmos|repack|proper|extended|uncut|imax|complete|season)\b/gi

// What addons draw their display titles with — only shapes seen in a real
// response (one fixture per addon in check:torrents), and each matched by its
// look rather than its line, because no two addons agree on the layout.

/**
 * "💾 2.1 GB", "📦 4.2 GB / 10 GB", "💾 4.35 GiB", "Size: 790 MiB". The first one
 * is the file's. A comma is a decimal point to most of Europe and some panels
 * write "2,5 GB" — read as "5 GB" that is a film twice its real weight, which is
 * the disk budget, `isBloated` and `shouldStream` all answering the wrong
 * question. Two digits at most, so a thousands-grouped "1,234 GB" is not read as
 * 1.234 GB.
 */
const SIZE = /(\d+(?:[.,]\d{1,2})?)\s*([KMGT])i?B\b/i

/**
 * "👤 40", "👥 36 seeders", "👥 S:40", "Seeders: 40". The word needs its colon, or
 * Seed* (2007) has 2007 seeders. Thousands grouping is taken because a source
 * that writes "👤 1,234" was otherwise read as **one** seeder — putting the
 * best-seeded release in the swarm under `THIN` and demoting it a whole tier,
 * which is the exact opposite of what it deserved.
 */
const SEEDERS = /(?:👤|👥|\bseed(?:er)?s?\s*:)\s*(?:S:\s*)?(\d+(?:[,.\u202F\u00A0]\d{3})*)/i

/**
 * Where a result came from, first name only: "🔗 a,b,c" is every scraper that
 * found it and "🔎 a| a" a repeat. Asked in this order rather than read in the
 * text's: one addon puts the release group behind ⚙ beside its 🔗, and another
 * spends 🌐 on the languages, so each counts only where nothing before it does.
 */
const SOURCE = [/🔗\uFE0F?\s*([^\s,|]+)/, /(?:⚙|🔎|\bsource:)\uFE0F?\s*([^\s,|]+)/i, /🌐\uFE0F?\s*([^\s,|]+)/]

/**
 * A resolution, and whatever the label says after it ("4k DV | HDR"). `uhd`
 * because a scene 4k is routinely labelled only that ("Film.2021.UHD.BluRay.
 * REMUX") and a release with no tier at all ranks below every 480p — the sharpest
 * copy in the list, last.
 */
const RESOLUTION = /\b(\d{3,4}p|4k|uhd)\b(.*)/i

/** Emoji and flags. `\p{Emoji}` would take in the digits too. */
const ICON = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u
const LEADING_ICONS = /^[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u200D\s]+/u

/**
 * One result a source returned. Most are torrents, but the same protocol also
 * carries plain HTTP links — that is what a debrid addon answers with, having
 * already fetched the torrent on its own servers, and what an addon that hosts
 * its own files answers with. A release has an info hash or a `url`, never both.
 */
export interface Release {
  /** Release name, e.g. "Sintel 2010 1080p BluRay x264". */
  name: string
  hash: string
  /**
   * A link to play directly, '' for a torrent. It needs no swarm, no metadata
   * round trip and no disk, so a release that has one is preferred within its
   * quality tier and is exempt from the storage budget.
   */
  url: string
  /** Index of the wanted file inside the torrent, when the source knows it. */
  fileIdx: number | null
  /**
   * The file inside the torrent this result points at, when the source names one.
   * Only season packs have it, and it's the only place the episode is spelled
   * out — the release name above says "S01", not which episode.
   */
  file: string | null
  /**
   * null when the source didn't say, which is not zero: a result off a debrid
   * hash list names no swarm, and reading that as dead left a whole source's
   * search with nothing to play.
   */
  seeders: number | null
  /** Human size of the file we'd stream, e.g. "2.1 GB". */
  size: string
  bytes: number
  /** Whatever the source labelled the result's origin with, if anything. */
  source: string
  /**
   * "1080p", "720p", "4k DV | HDR", … as labelled by the source, with one spelling
   * per tier ("2160p" is "4k") so two sources' copies land under one picker chip.
   */
  quality: string
  magnet: string
}

interface RawStream {
  name?: string
  title?: string
  /** What `title` was renamed to; addons emit one or the other. */
  description?: string
  infoHash?: string
  fileIdx?: number
  url?: string
  sources?: string[]
  behaviorHints?: { videoSize?: number, filename?: string }
}

function magnetFor(hash: string, name: string, sources?: string[]) {
  // A stream's `sources` are prefixed entries: "tracker:udp://…", "dht:<hash>".
  const own = (sources ?? []).filter(s => s.startsWith('tracker:')).map(s => s.slice(8))
  const trackers = [...new Set([...own, ...TRACKERS])]
  const tr = trackers.map(t => `&tr=${encodeURIComponent(t)}`).join('')
  return `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(name)}${tr}`
}

/**
 * One stream from a source -> one release. The protocol fixes the fields but
 * not the text: everything past the info hash lives in a display title that
 * each addon draws its own way — `👤 375 💾 928.25 MB ⚙️ origin` under the name,
 * `📄 name` over `👤 40 💾 2.1 GB 🔎 origin`, or `📦 … 👤 … 🔗 origin` with the
 * name only in the hints. So a field is read by what it looks like and never by
 * the line it is on, which is also what reads an addon nobody here has seen yet.
 */
const ENTITY: Record<string, string> = { 'nbsp': ' ', 'amp': '&', 'quot': '"', '#39': '\'', 'lt': '<', 'gt': '>' }

export function toRelease(raw: RawStream): Release | null {
  // Either something to fetch or something to open. A stream with neither hands
  // playback to another app or another protocol, which is not ours to follow.
  const url = /^https?:\/\//i.test(raw.url ?? '') ? raw.url! : ''
  if (!raw.infoHash && !url)
    return null

  // Some indexers pass their HTML on undecoded: "… Subs KINGDOM&nbsp;".
  const title = (raw.description || raw.title || '').replace(/&(nbsp|amp|quot|#39|lt|gt);/g, (_, e: string) => ENTITY[e]!)
  const lines = title.split('\n').map(line => line.replace(LEADING_ICONS, '').trim())
  // A release name comes first, on a line of its own at most behind one icon
  // ("📄 Sintel…"), and spells out a detail or two. A line of fields has icons
  // all through it, and some descriptions are nothing else — the name is then
  // only in the hints.
  const [first = ''] = lines
  const named = !ICON.test(first) && (first.match(DETAIL)?.length ?? 0) >= 2
  const name = named ? first : raw.behaviorHints?.filename || first
  // Extension off first: a `.ts` file is a container, not a telesync.
  if (!name || JUNK.test(name.replace(VIDEO_EXT, '')))
    return null

  const size = title.match(SIZE)
  // Debrid addons have already resolved the file, so they tend to give its
  // exact length here instead of drawing the stats line a torrent needs.
  const bytes = size
    ? Number(size[1]!.replace(',', '.')) * 1024 ** ('KMGT'.indexOf(size[2]!.toUpperCase()) + 1)
    : raw.behaviorHints?.videoSize ?? 0

  // The addon's own label says it best ("<addon>\n4k DV | HDR", "[TORRENT🧲]
  // <addon> 2160p"); the release name answers for one that doesn't.
  const label = (raw.name ?? '').match(RESOLUTION)
  const tier = (label ?? name.match(RESOLUTION))?.[1]!.toLowerCase().replace('2160p', '4k').replace('uhd', '4k') ?? ''
  const quality = label ? tier + label[2]!.trimEnd() : tier

  // A link that says neither how big nor how sharp is the addon talking — an
  // error, "not released yet" — and ranked as a link it can beat a real copy.
  // Unless it names a file or a playlist: an addon scraping hosters sizes
  // nothing and labels little, and every one of its real streams looks like this.
  if (url && !bytes && !quality && !MEDIA_URL.test(url))
    return null

  const seeders = title.match(SEEDERS)
  return {
    name,
    hash: raw.infoHash ?? '',
    url,
    fileIdx: raw.fileIdx ?? null,
    file: lines.slice(1).find(line => VIDEO_EXT.test(line)) ?? null,
    seeders: seeders ? Number(seeders[1]!.replace(/[,.\u202F\u00A0]/g, '')) : null,
    size: size ? size[0] : bytes ? bytesText(bytes) : '',
    bytes,
    source: SOURCE.map(re => title.match(re)?.[1]).find(Boolean) ?? 'unknown',
    quality,
    magnet: raw.infoHash ? magnetFor(raw.infoHash, name, raw.sources) : '',
  }
}

/** What makes two results the same result — a hash for a torrent, the link itself for a link. */
export function releaseKey(r: Release) {
  return r.url || r.hash
}

function rank(t: Release) {
  const i = order.indexOf(tier(t.quality))
  return i === -1 ? QUALITY_ORDER.length : i
}

/** More bytes than this tier needs to look good — a bigger bill for the same picture. */
export function isBloated(t: Release) {
  return t.bytes > (SWEET_BYTES[tier(t.quality)] ?? MAX_BYTES)
}

/**
 * Which of these give their own tier away on size — see `STARVED`. Built once
 * per pick rather than asked per release, because what it compares against is
 * the list's median and not anything the release carries.
 */
function starvedIn(list: Release[]) {
  const sizes = new Map<string, number[]>()
  for (const t of list) {
    if (!t.bytes)
      continue
    const seen = sizes.get(tier(t.quality)) ?? []
    seen.push(t.bytes)
    sizes.set(tier(t.quality), seen)
  }

  const floor = new Map<string, number>()
  for (const [key, all] of sizes) {
    // Two copies are each other's outlier. Say nothing rather than guess.
    if (all.length < SAMPLE)
      continue
    all.sort((a, b) => a - b)
    floor.set(key, all[all.length >> 1]! * STARVED)
  }

  return (t: Release) => !!t.bytes && t.bytes < (floor.get(tier(t.quality)) ?? 0)
}

/**
 * What a release name says it carries, and how to ask this device about each.
 *
 * A name is all a source gives us to go on, but it is only half the question —
 * the other half is which player is behind the controls, and they differ wildly:
 *
 *   - `android` is a MediaCodec mime type, answered from the platform's own
 *     decoder list (see `deviceCodecs`). This is why the same release is fine on
 *     an Android TV box, which nearly always has Dolby and HEVC in hardware, and
 *     silent on a mid-range phone, which often has neither.
 *   - `mime` is what MediaSource is asked where the player is the webview's
 *     `<video>` — a browser, i.e. `bun run dev`. TrueHD has none because there
 *     is no MSE string for it, and no webview has ever decoded one.
 */
const CODECS = [
  { re: /\be-?ac-?3\b|\bdd[p+]/i, android: 'audio/eac3', mime: 'audio/mp4; codecs="ec-3"' },
  { re: /\bac-?3\b|\bdd5[\W_]?1\b/i, android: 'audio/ac3', mime: 'audio/mp4; codecs="ac-3"' },
  { re: /\bdts/i, android: 'audio/vnd.dts', mime: 'audio/mp4; codecs="dtsc"' },
  { re: /\btruehd\b|\batmos\b/i, android: 'audio/true-hd', mime: '' },
  { re: /\bx265\b|\bh\.?265\b|\bhevc\b/i, android: 'video/hevc', mime: 'video/mp4; codecs="hvc1.1.6.L93.B0"' },
  { re: /\bav1\b/i, android: 'video/av01', mime: 'video/mp4; codecs="av01.0.05M.08"' },
  // Main 10. MediaCodec doesn't split HEVC by profile, and in practice a device
  // with a hardware HEVC decoder has the 10-bit profile too.
  { re: /\b10.?bits?\b/i, android: 'video/hevc', mime: 'video/mp4; codecs="hvc1.2.4.L120.B0"' },
]

/**
 * No codec to ask about — a remux is a full-bitrate disc, which is a bandwidth
 *  problem before it is a decoding one.
 */
const RISKY = /\bremux\b/i

/**
 * Can the player on this device decode this? `null` where there is nobody to ask
 * — a `bun run check:*` with no browser around it — and the caller falls back to
 * the release name alone, which is the cautious answer.
 */
function canDecode(c: { android: string, mime: string }): boolean | null {
  const codecs = deviceCodecs()
  if (codecs)
    return codecs.has(c.android)
  const mse = (globalThis as { MediaSource?: { isTypeSupported?: (type: string) => boolean } }).MediaSource
  if (c.mime && mse?.isTypeSupported)
    return mse.isTypeSupported(c.mime)
  return null
}

export function isAwkward(t: Release) {
  // mpv carries its own ffmpeg and cares about none of this.
  if (hasNativePlayer())
    return false
  const name = `${t.name} ${t.quality}`
  return RISKY.test(name) || CODECS.some(c => c.re.test(name) && canDecode(c) !== true)
}

/**
 * Best quality tier we'd actually stream, then the copies of it that aren't
 * bloated, and within those the most seeders. `maxBytes` is the device's storage
 * budget: a release that can't fit on the disk is no use however good it is.
 *
 * `compatible` breaks ties towards what this device can actually decode, which
 * `isAwkward` now asks the platform rather than guessing from the name — so a TV
 * box keeps the Dolby copy it can play and a phone without the decoder doesn't.
 *
 * It stays *below* the quality tier: dropping a whole tier to dodge a codec is
 * the wrong trade now that the check is accurate, since anything it demotes is
 * something this device genuinely cannot play at any resolution.
 *
 * A direct link wins the last tiebreak before seeders: same picture, same
 * bitrate, but it starts at once and nothing has to be kept on the disk.
 *
 * A copy that gives its tier away is ranked as the tier below rather than
 * dropped — too few bits for the label (`STARVED`), or too few peers to deliver
 * them (`THIN`), or a swarm the source never counted. Subtitles painted on
 * (`HARDSUB`) go further, behind everything. Among healthy swarms a service's
 * own file beats a capture of it (`CAPTURE`). Demoted and not removed
 * because it is still the best thing here when there is nothing under it, which
 * is the whole of the 4k fallback: ask for 2160p, and a 2160p nobody is seeding
 * loses to a healthy 1080p on its own.
 *
 * `room` is how big a film this device can keep. A copy over it still plays — it
 * streams through a buffer instead (`shouldStream`) — so it is not dropped, only
 * beaten by an equal one that fits, which can then be watched again offline.
 */
export function pickBest(list: Release[], maxBytes = MAX_BYTES, compatible = false, room = Number.POSITIVE_INFINITY): Release | null {
  const limit = Math.min(MAX_BYTES, maxBytes)
  const starved = starvedIn(list)
  // Neither test applies to a link: there is no swarm to have seeders, and
  // nothing is written to the disk the budget is protecting. Only a zero the
  // source actually said is a dead swarm.
  const usable = list.filter(t => !!t.url || ((t.seeders ?? 1) > 0 && (!t.bytes || t.bytes <= limit)))
  // Every test once per release, not once per comparison: sorting two hundred
  // releases ran a dozen regexes in each of ~1500 comparisons, 150ms on the TV
  // for a list that only ever wanted its first entry.
  const rows = usable.map(t => {
    const at = rank(t)
      + Number(starved(t) || (!t.url && (t.seeders ?? 0) < THIN))
      + (HARDSUB.test(`${t.name} ${t.file ?? ''}`) ? QUALITY_ORDER.length : 0)
    const awkward = compatible && isAwkward(t)
    const bloated = isBloated(t)
    return { t, at, awkward, bloated, level: `${at} ${awkward} ${bloated}`, capture: CAPTURE.test(t.name) }
  })
  // A capture gives way to a service's own file with at least half its peers,
  // among copies otherwise level with it — 2606 against 2832 is the same
  // stream, 40 against 2832 is not. Ahead of fitting on the disk, because the
  // TV can keep Clayface's 2 GB WEBRip and not the 3.67 GB WEB-DL: a copy that
  // streams plays just as well, and subtitles painted on are there for good.
  const clean = new Map<string, number>()
  for (const r of rows) {
    if (!r.capture)
      clean.set(r.level, Math.max(clean.get(r.level) ?? 0, r.t.seeders ?? 0))
  }
  const key = ({ t, at, awkward, bloated, level, capture }: typeof rows[number]) => [
    at,
    Number(awkward),
    Number(bloated),
    Number(capture && (clean.get(level) ?? -1) * 2 >= (t.seeders ?? 0)),
    // A link keeps nothing on the disk, so it always fits.
    Number(!t.url && t.bytes > room),
    Number(!t.url),
    -(t.seeders ?? 0),
  ]
  let best: Release | null = null
  let lowest: number[] = []
  for (const r of rows) {
    const k = key(r)
    const i = k.findIndex((v, j) => v !== lowest[j])
    if (!best || k[i]! < lowest[i]!) {
      best = r.t
      lowest = k
    }
  }
  return best
}

async function searchOne(base: string, path: string): Promise<Release[]> {
  // An addon that scrapes sites on request answers when its slowest scrape gives
  // up, and one of those gives up at 30 s — every series search on it outlasted
  // the 20 s this used to allow, and arrived as "No source answered".
  const res = await fetch(base + path, { signal: AbortSignal.timeout(40000) })
  if (!res.ok)
    throw new Error($t('{playlist} answered HTTP {status}', { playlist: hostOf(base), status: res.status }))

  const data = await res.json() as { streams?: RawStream[] }
  return (data.streams ?? []).flatMap(s => toRelease(s) ?? [])
}

/**
 * Everything the configured sources know for a movie, or for one episode of a
 * show. Sources are searched together and their results merged: one being
 * down or slow costs its results, not the search.
 */
export async function findReleases(imdbId: string, season = 0, episode = 0): Promise<Release[]> {
  if (!sources.length)
    throw new Error(NO_SOURCES())

  const series = season > 0 && episode > 0
  const id = series ? `${imdbId}:${season}:${episode}` : imdbId
  const path = `/stream/${series ? 'series' : 'movie'}/${id}.json`

  const results = await Promise.allSettled(sources.map(base => searchOne(base, path)))
  const failed = results.flatMap((r, i) => r.status === 'rejected' ? [plainly(r.reason, hostOf(sources[i]!)).message] : [])
  // One source down out of several is not worth an error. All of them is — and
  // it reads the same as "nothing found" unless we say so.
  if (failed.length === results.length)
    throw new Error($t('No source answered: {reason}', { reason: failed[0]! }))

  // Two sources drawing on the same origins hand back the same release twice;
  // first one wins, so the order sources were added in is the preference order.
  const seen = new Map<string, Release>()
  for (const t of results.flatMap(r => r.status === 'fulfilled' ? r.value : [])) {
    if (!seen.has(releaseKey(t)))
      seen.set(releaseKey(t), t)
  }

  return [...seen.values()]
}

// --- Local engine -------------------------------------------------------------
// The librqbit HTTP + streaming server the Tauri backend starts on boot
// (src-tauri/src/lib.rs). Everything below is plain fetch() against it.

export const ENGINE = 'http://127.0.0.1:3030'

export interface EngineFile {
  name: string
  length: number
  included: boolean
  /** Path parts relative to the torrent's output folder, last one the file. */
  components?: string[]
}

export interface TorrentStats {
  /** "initializing" | "live" | "paused" | "error" */
  state: string
  error: string | null
  progress_bytes: number
  uploaded_bytes: number
  total_bytes: number
  finished: boolean
  /** Bytes we hold of each file, in the torrent's own file order. */
  file_progress: number[]
  live: null | {
    download_speed: { mbps: number, human_readable: string }
    upload_speed: { mbps: number, human_readable: string }
    time_remaining: { human_readable: string } | null
    snapshot: { peer_stats: { live: number, seen: number } }
  }
}

/** A torrent as the engine lists it. */
export interface EngineTorrent {
  id: number
  info_hash: string
  name: string | null
  output_folder: string
  files?: EngineFile[]
  stats?: TorrentStats
  /** How many pieces the torrent is cut into. See `pieceMap`. */
  total_pieces?: number
}

/**
 * Where new torrents are written, from the storage setting. Empty means the
 * engine's own default (a folder in the app's cache dir). It lives here rather
 * than being threaded through every caller because `addTorrent` is the only
 * place a torrent is ever created — the settings store pushes it on change.
 */
let downloadDir = ''

export function setDownloadDir(path: string) {
  downloadDir = path.trim()
}

/**
 * Where a film that streams rather than downloads is written — the app's own
 * cache, whatever the storage setting says (see src-tauri/src/buffer.rs for
 * why). It is also what makes a torrent a stream: nothing else marks one, so a
 * crash leaves no list to reconcile. Pushed in by the downloads store, and ''
 * until the backend has said, which leaves everything a download.
 */
let streamDir = ''

export function setStreamDir(path: string) {
  streamDir = path
}

/** Is a torrent kept in this folder a stream, deleted the moment it stops playing? */
export function isStream(folder: string) {
  return !!streamDir && folder.startsWith(streamDir)
}

/**
 * `paused` adds without starting, which is how a stream arrives: it is started
 * once its window is set (`buffer` in the downloads store), because until then
 * it downloads the whole film at full speed. A torrent the engine already holds
 * is left as it was either way.
 */
/**
 * How long the engine may spend asking the swarm for a magnet's details.
 *
 * It holds the request open until some peer answers, so a release whose swarm
 * has gone never answers at all — measured against a hash nobody seeds: still
 * waiting after two minutes, with a spinner on screen and nothing to press but
 * Back. Long enough for a thin swarm behind a NAT, finite so that a dead one
 * becomes a sentence the viewer can act on.
 */
const METADATA_MS = 90_000

/** The engine's own words for a refusal, out of the JSON it wraps them in. */
async function engineSaid(res: Response) {
  const body = await res.text()
  try {
    return String(JSON.parse(body).human_readable || body)
  }
  catch {
    return body
  }
}

export async function addTorrent(magnet: string, dir = downloadDir, paused = false, only: number | null = null) {
  // Only new torrents move: the engine remembers an existing one's folder, and
  // its data is already sitting in it.
  const folder = `${dir ? `&output_folder=${encodeURIComponent(dir)}` : ''}${paused ? '&paused=true' : ''}`
  // Narrowed on the add, not after it, when the file is already known. Added
  // whole, a pack has every file created at full length — 86 films, 269 GB,
  // for the one being watched — and any later hash check reads all of them:
  // measured at 111 s of "initializing" on that pack, long past `limitToFiles`
  // giving up, so it was never narrowed and never windowed either.
  const files = only != null ? `&only_files=${only}` : ''
  const res = await fetch(`${ENGINE}/torrents?overwrite=true${folder}${files}`, {
    method: 'POST',
    body: magnet,
    signal: AbortSignal.timeout(METADATA_MS),
  }).catch((e: unknown) => {
    // Anything but the leash above is the engine not being there at all.
    if ((e as Error)?.name === 'TimeoutError')
      throw new Error($t('No peer answered with this release\'s details, so there is nothing to play yet. Try a different one.'))
    throw new Error($t('Torrent engine offline.'))
  })
  if (!res.ok) {
    const reason = await engineSaid(res)
    // The system's own refusal, which with a folder picked by hand is nearly
    // always that folder: a drive that isn't plugged in, or one it can't write.
    if (dir && dir === downloadDir && /\(os error \d+\)/.test(reason))
      throw new Error($t('Ventic can\'t write to {folder} ({reason}). If that is on a drive, connect it, or choose another download folder in Settings → Storage.', { folder: dir, reason: reason.replace(/^.*: | \(os error \d+\)$/g, '') }))
    throw new Error($t('Torrent engine said {status}: {reason}', { status: res.status, reason }))
  }
  const added = await res.json() as {
    id: number | null
    details: { name: string | null, info_hash: string, files: EngineFile[] | null }
  }
  if (added.id == null)
    throw new Error($t('The torrent engine accepted the magnet but gave it no id.'))
  return { ...added, id: added.id }
}

/**
 * How release names spell one episode: "S01E02", "s1e2", "S01.E02", "1x02".
 * `0*` covers both zero-padded and bare numbers, and the trailing guard keeps
 * E02 from matching E020.
 */
function episodePattern(season: number, episode: number) {
  return new RegExp(`(?:s0*${season}[\\s._-]*e0*${episode}|\\b0*${season}x0*${episode})(?!\\d)`, 'i')
}

/**
 * Which file inside the torrent to play. A season pack holds every episode and
 * only the file names say which is which, so the wanted episode is matched by
 * name first — the addon's `fileIdx` is missing on plenty of sources, and
 * falling straight through to "largest video" is what quietly plays episode 1
 * when you asked for episode 2.
 */
export function pickVideoFile(
  files: EngineFile[],
  hint: number | null,
  want?: { season?: number, episode?: number },
) {
  const videos = files
    .map((f, index) => ({ ...f, index }))
    .filter(f => VIDEO_EXT.test(f.name))
  if (!videos.length)
    return null

  if (want?.season && want?.episode) {
    const pattern = episodePattern(want.season, want.episode)
    const match = videos.find(f => pattern.test(f.name))
    if (match)
      return match.index
  }

  if (hint != null && videos.some(f => f.index === hint))
    return hint

  // No `S01E02` anywhere and nobody named a file: the bare number is all a
  // fansub pack ever writes ("[Group] Show - 02 [1080p].mkv", "Show - Episode
  // 2"), and every episode in one weighs about the same, so falling through to
  // the biggest file plays an arbitrary episode of the right show. That is the
  // Anime section's ordinary case, not an exotic one.
  //
  // Only when exactly one file carries the number, which is what makes it safe:
  // a resolution, a year, a codec and a channel count are all numbers too, and
  // any of them appearing in a second file means this cannot tell which is
  // which — so it says nothing rather than guessing. `\b` around it is why
  // "1080p" and "x265" are not episode 8 or episode 5.
  if (want?.episode && videos.length > 1) {
    const bare = new RegExp(`\\b0*${want.episode}\\b`)
    const named = videos.filter(f => bare.test(f.name.split('/').pop() ?? f.name))
    if (named.length === 1)
      return named[0]!.index
  }

  // A torrent already in the engine remembers what it was narrowed to, which is
  // the file someone picked last time — better than guessing again.
  const included = videos.filter(f => f.included)
  const from = included.length && included.length < videos.length ? included : videos
  return from.sort((a, b) => b.length - a.length)[0]!.index
}

/** Full path inside the torrent — a `Subs/` folder spells the episode there. */
function filePath(f: EngineFile) {
  return f.components?.length ? f.components.join('/') : f.name
}

/** The episode a file name spells out, if it spells one at all. */
function episodeIn(name: string) {
  const m = name.match(/\bs(\d{1,2})[\s._-]*e(\d{1,3})(?!\d)|\b(\d{1,2})x(\d{2})(?!\d)/i)
  return m ? { season: Number(m[1] ?? m[3]), episode: Number(m[2] ?? m[4]) } : null
}

/**
 * What a torrent — or one file inside it — was downloaded *for*: `ventic.cached`
 * read backwards. That map is the only record of which title fetched which
 * copy, and without it the downloads page plays a bare magnet: no id, so the
 * player has nothing to record progress against and the film never reaches
 * History or Continue watching.
 *
 * A season pack is the awkward one, because it only ever gains an entry for the
 * episode that was actually asked for. The rest are read off the file name —
 * which is safe here and nowhere else: the pack's siblings already say which
 * show this is, so the name is only being trusted for the episode number it
 * spells out.
 *
 * Empty when nothing filed it (a pasted magnet is nobody's title) and empty
 * rather than a guess when a pack is ambiguous — a wrong id writes progress
 * onto a film nobody watched, which is worse than writing none.
 */
export function filedAs(
  cached: Record<string, { hash: string, file: number }>,
  hash: string,
  index: number | null = null,
  file?: EngineFile,
) {
  // Case-insensitively, as `heldCopy` matches: this map is written with the hash
  // as one endpoint spells it and read with the hash as another one does, and
  // librqbit and the addons do not agree on the case. A miss here is silent —
  // the film plays as a bare magnet and its progress, History and Continue
  // watching entry are simply never written.
  const want = hash.toLowerCase()
  const mine = Object.entries(cached).filter(([, c]) => c.hash.toLowerCase() === want)

  // Nothing says which file the whole-torrent Play button will land on, so one
  // entry is an answer and two are a coin toss.
  if (index == null)
    return mine.length === 1 ? mine[0]![0] : ''

  const exact = mine.find(([, c]) => c.file === index)
  if (exact)
    return exact[0]

  const ep = file && episodeIn(filePath(file))
  const show = mine.map(([key]) => parseKey(key)).find(k => k.type === 'tv' && k.season)
  return ep && show ? progressKey('tv', show.id, ep.season, ep.episode) : ''
}

/** What a release name says once the scene furniture is taken off it. */
export interface ReleaseName {
  /** "House.of.the.Dragon.S01.1080p…" -> "House of the Dragon". */
  title: string
  year: string
  /** 0 when the name doesn't say. */
  season: number
  episode: number
}

/**
 * Take a release name apart into something a metadata service can be searched
 * with. `House.of.the.Dragon.S01.1080p.BluRay.x265[eztv.re]` is not a title any
 * catalogue has ever heard of, and handing it to one whole is why a magnet used
 * to find no subtitles at all.
 *
 * Scene and p2p names are `Title.Separators.Then.Every.Technical.Detail`, so the
 * title is simply everything before the first detail. Two things stop that from
 * eating real titles:
 *
 * - A year later than next year is part of the name, not a release year, which
 *   is what keeps *Blade Runner 2049* whole.
 * - A detail with nothing in front of it isn't the boundary — otherwise *1917*
 *   and *2012* parse to an empty title and match everything.
 *
 * ponytail: a title whose own words are release tokens ("Alien: Covenant" is
 * fine, "The Post 2017" is fine, but "4K" or "Extended Family" would clip) is
 * left clipped. Reach for a real parser (parse-torrent-title) only if that ever
 * shows up in practice — this is 20 lines and covers everything seen so far.
 */
export function parseRelease(name: string): ReleaseName {
  const text = (name.split('/').pop() ?? '')
    // A container extension, and the tracker's tag: "[eztv.re]", "(YTS.MX)".
    .replace(/\.(?:mkv|mp4|avi|m4v|mov|ts|webm)$/i, '')
    .replace(/[._]+/g, ' ')
    .trim()

  const limit = new Date().getFullYear() + 1
  const plausible = (token: string) => !/^\d{4}$/.test(token) || Number(token) <= limit

  let cut = text.length
  for (const m of text.matchAll(DETAIL)) {
    if (m.index && plausible(m[0])) {
      cut = m.index
      break
    }
  }

  // What's left over from a title: a leading tracker tag, and the bracket a
  // year was opened with, which the cut lands in the middle of.
  const title = text.slice(0, cut)
    .replace(/[[(][^\])]*[\])]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/[\s\-–—:[(]+$/, '')
    // A fansub pack writes the episode as a bare number behind a dash, which no
    // catalogue has ever heard of as part of a title — "Show Name - 02" matched
    // nothing, so an anime played from a magnet found no subtitles at all. After
    // the bracket above, which is what the cut leaves dangling. The dash is what
    // makes it safe: a year, a resolution and a sequel number are never written
    // that way.
    .replace(/\s[-–—]\s*\d{1,3}$/, '')
    .trim()

  // The year is the first plausible one *after* the title, so the 2049 in
  // "Blade Runner 2049 2017" is read as part of the name and the 2017 as a year.
  const year = text.slice(cut).match(/\b(?:19|20)\d{2}\b/)
  const ep = episodeIn(text)
  return {
    title,
    year: year && plausible(year[0]) ? year[0] : '',
    season: ep?.season ?? Number(text.match(/\bs(\d{1,2})\b/i)?.[1] ?? 0),
    episode: ep?.episode ?? 0,
  }
}

/**
 * The subtitle files that belong to the video being played, so they come down
 * with it. A release that ships its own is the best copy there is — already cut
 * to this exact encode, and no OpenSubtitles round trip to get it.
 *
 * The whole difficulty is a season pack, where 60 subtitle files sit beside 60
 * episodes: the episode number is the only thing tying one to the other, and it
 * is spelled out whether they're siblings (`Show.S01E07.eng.srt`) or filed under
 * `Subs/Show.S01E07/2_English.srt`. With a single video in the torrent there is
 * nothing to tell apart, and the few MB of taking every language it ships buys
 * the whole picker.
 */
export function pickSubtitleFiles(files: EngineFile[], video: number): number[] {
  const subs = files.flatMap((f, index) => SUBTITLE_EXT.test(f.name) ? [{ f, index }] : [])
  if (!subs.length)
    return []

  const name = files[video]?.name ?? ''
  if (files.filter(f => VIDEO_EXT.test(f.name)).length < 2)
    return subs.map(s => s.index)

  const ep = episodeIn(name)
  // A pack whose files carry no episode number at all: the video's own name is
  // then the shared part, which is what a `.eng.srt` beside it repeats.
  const wanted = ep
    ? (path: string) => episodePattern(ep.season, ep.episode).test(path)
    : (path: string) => path.includes(name.replace(/\.[^.]+$/, ''))

  return subs.filter(s => wanted(filePath(s.f))).map(s => s.index)
}

/**
 * Download only these files. Without it a season pack quietly pulls all 60
 * episodes down while you watch one of them.
 */
export async function limitToFiles(id: number, indexes: number[]) {
  // Retried, because the engine refuses this outright while the torrent is
  // still initialising ("can't update initializing torrent") — and that is
  // exactly the state a magnet is in the moment `POST /torrents` answers. The
  // race is won on a desktop and lost on a TV box, and losing it is not the
  // cosmetic failure the old comment here assumed: nothing narrows the torrent,
  // so watching one episode quietly pulls the whole season pack onto a device
  // with 8 GB of storage. A `catch` alone never saw it either — the refusal is
  // a 500 with a body, which `fetch` reports as a perfectly good response.
  for (let attempt = 0; attempt < 10; attempt++) {
    const ok = await fetch(`${ENGINE}/torrents/${id}/update_only_files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ only_files: indexes }),
    }).then(res => res.ok).catch(() => false)
    if (ok)
      return
    await new Promise(resolve => setTimeout(resolve, 300))
  }
}

/** `engineReason` for a torrent the swarm never answered. Not an engine fault. */
export const STALLED = 'stalled'

/**
 * What the engine says is actually wrong with the torrent behind a stream URL.
 *
 * The stream endpoint answers 500 for three unrelated reasons — the torrent is
 * still initialising, it is in an error state, or it holds no metadata — and
 * says the same "invalid state" about all of them. The torrent itself carries
 * the sentence worth reading, and a *paused* one carries none at all: it serves
 * headers and then never a byte, which looks identical to buffering. Naming
 * either is the difference between a bug report and a fix.
 */
export async function engineReason(url: string) {
  const parts = streamParts(url)
  if (!parts)
    return ''
  // From the *list*, which is the only endpoint that carries stats: the detail
  // one answers files and no stats at all, so asking it meant every sentence
  // below was unreachable — a paused torrent, a disk error and a dead swarm all
  // came out as the same "not ready yet, it may still be fetching metadata",
  // which is the guess this function exists to replace.
  const stats = (await listTorrents().catch(() => [])).find(t => t.id === parts.id)?.stats
  if (!stats)
    return ''
  if (stats.error)
    return stats.error
  if (stats.state !== 'live')
    return stats.state
  // Live, connected, and nothing arriving after the whole leash. Nothing here is
  // broken and nothing here can be fixed: the release has no seeders that will
  // talk to us, and the only useful thing to say is "pick another".
  //
  // What is *arriving*, not what has arrived: a pack holds bytes of the film
  // somebody watched last week, and reading those as health let a stream that
  // would never open report itself perfectly well.
  return !stats.finished && !stats.live?.download_speed.mbps ? STALLED : ''
}

/**
 * One torrent with its file list — the list endpoint doesn't carry files.
 *
 * `engine` is ours unless a film cast here is asking the device it came from
 * (see `mirrorParts`). That is another address on the LAN, which a webview may
 * not be let read whatever it answers, so it goes through Rust — as every other
 * request to another device does (utils/cast.ts).
 */
export async function torrentDetails(id: number, engine = ENGINE): Promise<EngineTorrent | null> {
  try {
    const get = engine === ENGINE || !('__TAURI_INTERNALS__' in globalThis) ? globalThis.fetch : tauriFetch
    const res = await get(`${engine}/torrents/${id}`)
    return res.ok ? await res.json() as EngineTorrent : null
  }
  catch {
    return null
  }
}

/**
 * One torrent's live figures, from the same two engines `torrentDetails` reads.
 *
 * Its own endpoint because neither of the others answers this question: the
 * details above carry no stats, and the list that does carries every other
 * torrent on that device with them. Asked of a mirror, it is how a film cast
 * here reports the swarm it is actually coming from — this device's engine has
 * never heard of it, so the player had nothing to show but a spinner.
 */
export async function torrentStats(id: number, engine = ENGINE): Promise<TorrentStats | null> {
  try {
    const get = engine === ENGINE || !('__TAURI_INTERNALS__' in globalThis) ? globalThis.fetch : tauriFetch
    const res = await get(`${engine}/torrents/${id}/stats/v1`)
    return res.ok ? await res.json() as TorrentStats : null
  }
  catch {
    return null
  }
}

export function streamUrl(id: number, index: number, engine = ENGINE) {
  return `${engine}/torrents/${id}/stream/${index}`
}

/**
 * The `{id}/stream/{index}` a stream URL names on *this* device's engine, or
 * null for anything else. A cast mirror's URL has the same shape, but its ids
 * are the sending device's: asked of the engine here, torrent 13 is some other
 * film or none, and a receiving screen listed that film's subtitles as its own.
 */
export function streamParts(url: string) {
  const m = url.startsWith(ENGINE) ? /\/torrents\/(\d+)\/stream\/(\d+)/.exec(url) : null
  return m ? { id: Number(m[1]), index: Number(m[2]) } : null
}

/**
 * Where one file sits in the torrent's flat byte stream, and how many pieces the
 * whole thing is cut into. Enough to turn a position in a film into a piece
 * index: pieces are uniform, so the index is that byte's share of the total and
 * the piece length itself never has to be known.
 */
export interface PieceMap {
  start: number
  length: number
  total: number
  pieces: number
}

export async function pieceMap(id: number, index: number): Promise<PieceMap | null> {
  const t = await torrentDetails(id)
  const file = t?.files?.[index]
  if (!file || !t?.total_pieces)
    return null
  return {
    start: t.files!.slice(0, index).reduce((n, f) => n + f.length, 0),
    length: file.length,
    total: t.files!.reduce((n, f) => n + f.length, 0),
    pieces: t.total_pieces,
  }
}

/**
 * Which pieces are on disk, one bit each, high bit of each byte first — the same
 * bitfield peers exchange. Worth refetching: it fills in as the download runs.
 */
export async function torrentHaves(id: number): Promise<Uint8Array | null> {
  try {
    const res = await fetch(`${ENGINE}/torrents/${id}/haves`, { headers: { accept: 'application/octet-stream' } })
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null
  }
  catch {
    return null
  }
}

/**
 * Can `fraction` of the way into that file be read without asking the swarm?
 *
 * Bitrate isn't constant, so a timestamp's byte offset is an estimate, and
 * decoding one frame reads on either side of it anyway. Hence the neighbours:
 * the answer has to stay false while any of the bytes a decoder would touch are
 * still missing, or reading them puts a piece request in front of the film.
 */
export function haveAt(map: PieceMap, haves: Uint8Array, fraction: number) {
  // Uniform pieces, so a byte's index is its share of the torrent. The last
  // piece is short, which rounds one past the end — hence the clamp.
  const at = (byte: number) => Math.min(map.pieces - 1, Math.floor((byte / map.total) * map.pieces))
  const first = at(map.start)
  const last = at(map.start + map.length)
  const piece = at(map.start + Math.max(0, Math.min(1, fraction)) * map.length)
  // A neighbour outside the file is nothing to wait for: no decoder reads past
  // the file's own bytes, and another file may not even be selected.
  const has = (i: number) => i < first || i > last || !!(haves[i >> 3]! & (0x80 >> (i & 7)))
  return has(piece - 1) && has(piece) && has(piece + 1)
}

/**
 * The unbroken stretch of that file on disk around `fraction` of the way in, as
 * two fractions of the file — or null when the position itself isn't there.
 *
 * What the subtitle sync may read. It used to take everything behind the
 * picture as on disk, which a stream forgets as it goes and a seek forward
 * never fetched. A piece comes off each end that isn't the file's own, for the
 * reason `haveAt` checks neighbours: a decoder reads past the exact byte.
 */
export function heldAround(map: PieceMap, haves: Uint8Array, fraction: number): [number, number] | null {
  const at = (byte: number) => Math.min(map.pieces - 1, Math.floor((byte / map.total) * map.pieces))
  const first = at(map.start)
  const last = at(map.start + map.length)
  const has = (i: number) => !!(haves[i >> 3]! & (0x80 >> (i & 7)))
  const piece = at(map.start + Math.max(0, Math.min(1, fraction)) * map.length)
  if (!has(piece))
    return null
  let lo = piece
  while (lo > first && has(lo - 1))
    lo--
  let hi = piece
  while (hi < last && has(hi + 1))
    hi++
  const size = map.total / map.pieces
  const part = (byte: number) => Math.max(0, Math.min(1, (byte - map.start) / map.length))
  return [lo === first ? 0 : part((lo + 1) * size), hi === last ? 1 : part(hi * size)]
}

/** Everything the engine holds, stats included — one request per poll. */
export async function listTorrents(): Promise<EngineTorrent[]> {
  const res = await fetch(`${ENGINE}/torrents?with_stats=true`)
  if (!res.ok)
    throw new Error($t('Torrent engine said {status}.', { status: res.status }))
  const data = await res.json() as { torrents: EngineTorrent[] }
  return data.torrents
}

// --- Seeding ------------------------------------------------------------------

/**
 * Session-wide rate ceilings, bytes/s, `null` for unlimited. Applies to peer
 * traffic only — the HTTP stream mpv reads from is not rate limited — and the
 * engine forgets them on restart, so the store re-applies them.
 */
export async function setLimits(uploadBps: number | null, downloadBps: number | null = null) {
  await fetch(`${ENGINE}/torrents/limits`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ upload_bps: uploadBps, download_bps: downloadBps }),
  }).catch(() => {}) // best effort: an unset limit costs bandwidth, not playback
}

/**
 * How fast we may seed, given the best upload rate ever measured on this line.
 *
 * A line's upload capacity can't be measured without saturating it, and there's
 * no speed test here, so the only honest number is the high-water mark of what
 * we've actually managed — which is only a real measurement while nothing is
 * capping it. Hence `probing`: seeding runs unlimited for a few minutes after
 * launch (never during playback), and what that reaches becomes the estimate.
 *
 * Half of it in the background, a quarter while watching: a saturated uplink
 * delays the ACKs of the stream you're downloading, so it's the one thing that
 * can make buffering worse while looking idle.
 */
export function uploadLimit(peakBps: number, watching: boolean, probing: boolean, override = 0) {
  // A number typed into the settings page is a decision, not an estimate: it
  // wins outright, including over the probe and the playback back-off.
  if (override > 0)
    return override
  if (probing && !watching)
    return null
  // Floors, so a line we've never measured still gives something back.
  return watching
    ? Math.max(32 * 1024, Math.round(peakBps * 0.25))
    : Math.max(64 * 1024, Math.round(peakBps * 0.5))
}

/** `forget` drops the torrent but keeps what's on disk; `delete` removes both. */
export async function torrentAction(id: number, action: 'pause' | 'start' | 'forget' | 'delete') {
  const res = await fetch(`${ENGINE}/torrents/${id}/${action}`, { method: 'POST' })
  if (!res.ok)
    throw new Error($t('Torrent engine said {status}: {reason}', { status: res.status, reason: await engineSaid(res) }))
}

export interface Started {
  /** Torrent id in the engine, or -1 for a direct link, which it never sees. */
  id: number
  /** Index of the video file inside the torrent, -1 for a direct link. */
  index: number
  /** What is playing, so the caller can come straight back to this copy. '' for a link. */
  hash: string
  /** Set for a direct link: play this instead of asking the engine for a stream. */
  url: string
  /** The release we picked, or null when the caller named one itself. */
  torrent: Release | null
  /** Streamed through a buffer rather than downloaded whole — see `shouldStream`. */
  stream: boolean
  /** Bytes in the file that plays, 0 for a link. What the buffer's bitrate comes from. */
  length: number
  /**
   * The engine was already downloading this torrent before the play asked for
   * it — a film someone pressed Download on, or the rest of a season pack. The
   * player leaves that one downloading when it closes (`release`); only what a
   * play started stops with it.
   */
  running: boolean
}

/**
 * What the engine still holds of a torrent played before, if it holds it at
 * all. `ready` means every byte of the wanted file is on disk — that copy plays
 * with no sources, no peers and no network of any kind.
 *
 * `want` is the file the caller named; without one the same guess `startTorrent`
 * makes is made here, since a magnet on its own says nothing about which file
 * inside it anyone means.
 */
async function heldCopy(hash: string, want: number | null, of?: { season?: number, episode?: number }) {
  const held = hash
    ? (await listTorrents().catch(() => [])).find(t => t.info_hash.toLowerCase() === hash.toLowerCase())
    : null
  if (!held)
    return null
  // The list carries per-file progress but not the lengths to compare it to.
  const files = (await torrentDetails(held.id))?.files ?? []
  const index = want ?? pickVideoFile(files, null, of)
  const size = index == null ? 0 : files[index]?.length ?? 0
  const have = index == null ? 0 : held.stats?.file_progress?.[index] ?? 0
  // Read before anything here starts it, off a list asked for just now — see `Started.running`.
  const s = held.stats
  const running = !!s && !s.finished && !s.error && (s.state === 'live' || s.state === 'initializing')
  return { id: held.id, hash: held.info_hash, files, index, ready: !!size && have >= size, folder: held.output_folder, running }
}

/**
 * The info hash a magnet names, '' for anything that isn't one. Taken as it is
 * spelled rather than validated: the only thing it is ever compared against is
 * the engine's own list, so a base32 magnet simply matches nothing there and
 * takes the long way round.
 */
function magnetHash(magnet: string) {
  return magnet.match(/xt=urn:btih:([^&]+)/i)?.[1] ?? ''
}

/**
 * Which files the engine should be fetching for this play: the video, the
 * subtitles that belong to it, and — for a torrent the engine already `held` —
 * whatever it was already told to fetch. A pack you are part-way through keeps
 * downloading what it was told to and *gains* this file, rather than being
 * reset to it. That includes a pack added whole, which was told every file:
 * narrowed to the one played, the rest of a season someone was downloading
 * stopped for good the first time they pressed Play on an episode of it.
 *
 * A torrent this play just added is narrowed to the file, whatever the add
 * named — added whole, a pack pulls all 60 episodes down for the one watched.
 */
function wantedFiles(files: EngineFile[], index: number, held: boolean) {
  const wanted = [index, ...pickSubtitleFiles(files, index)]
  return held ? [...new Set([...files.flatMap((f, i) => f.included ? [i] : []), ...wanted])] : wanted
}

/**
 * Play a copy the engine already holds, without adding anything: every byte of
 * the wanted file is on the disk, so there is nothing to fetch and nobody to
 * ask. This is the whole of what "offline" means here.
 */
async function playHeld(held: NonNullable<Awaited<ReturnType<typeof heldCopy>>>, torrent: Release | null): Promise<Started> {
  // A copy downloaded before the subtitles were ever asked for can still gain
  // them — the engine only fetches a file it was told to, and it will do that
  // when peers turn up. The film plays off the disk meanwhile.
  const missing = pickSubtitleFiles(held.files, held.index!).filter(i => !held.files[i]!.included)
  if (missing.length)
    await limitToFiles(held.id, [...held.files.flatMap((f, i) => f.included ? [i] : []), ...missing])
  // A short episode can fit inside its own buffer, and is still a stream.
  return { id: held.id, index: held.index!, hash: held.hash, url: '', torrent, stream: isStream(held.folder), length: held.files[held.index!]?.length ?? 0, running: held.running }
}

/** Release names and TMDB titles compared on the letters only. */
function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/^the /, '').trim()
}

/**
 * A copy of this title the engine already holds but never filed under it — a
 * pasted magnet, or something downloaded before the title had a `cached` entry.
 * Release names lead with the title, so the name is enough to adopt it, and
 * adopting beats searching sources the user may not even have.
 *
 * Deliberately strict: the title has to end on a word boundary (or "Alien"
 * adopts "Aliens"), a known year has to agree with the one in the release (or
 * one Dune plays as the other), and a pack only counts if it really holds the
 * wanted episode — `pickVideoFile` would otherwise fall back to the largest
 * file and play episode 1.
 */
async function heldByName(name: string, year = '', season = 0, episode = 0) {
  const want = slug(name)
  // Short titles ("Up", "It") match far too much to adopt on a name alone.
  if (want.length < 4)
    return null

  for (const t of await listTorrents().catch(() => [])) {
    const other = slug(t.name ?? '')
    if (other !== want && !other.startsWith(`${want} `))
      continue

    const found = other.slice(want.length).match(/\b(19|20)\d{2}\b/)
    if (year && found && found[0] !== year)
      continue

    if (season && episode) {
      const files = (await torrentDetails(t.id))?.files ?? []
      if (!files.some(f => episodePattern(season, episode).test(f.name)))
        continue
    }
    return t.info_hash
  }
  return null
}

/**
 * Search -> pick -> add -> download only the wanted file. The player streams the
 * result; the download button just leaves it running in the background.
 */
export async function startTorrent(options: {
  /**
   * What to search the sources with, or something that fetches it. A function
   * is only called once a search is really going to happen: a copy already on
   * disk needs no id, and that id is the TMDB round trip a downloaded film
   * would otherwise be held up by.
   */
  imdbId?: string | null | (() => Promise<string | null | undefined>)
  /** Skips the source lookup entirely. */
  magnet?: string
  /** Ditto, for a release that was a direct link rather than a torrent. */
  url?: string
  /**
   * A file on this machine's own disk that the user attached to this title.
   * Beaten by a hand-picked release, since asking for a specific torrent is a
   * decision about *this* play; beats everything else, including a copy in the
   * engine, because it is the copy they said they wanted.
   */
  local?: string
  season?: number
  episode?: number
  /** Play exactly this file — the downloads page already knows which one. */
  fileIndex?: number | null
  /**
   * Title and year as TMDB spells them, read late — the same lookup `imdbId`
   * waits for is what fills it in. Only used to adopt a download the engine
   * already holds but has under no title — see `heldByName`.
   */
  named?: () => { title: string, year?: string } | null | undefined
  /**
   * The copy this title was played from last time. Tried before anything is
   * searched, and the reason a downloaded film starts instantly and offline.
   */
  cached?: { hash: string, file: number } | null
  /**
   * The info hash of a release someone picked by hand for this title. Preferred
   * when the sources are searched, as long as they still list it alive — see
   * `picked` in the downloads store.
   */
  prefer?: string
  /**
   * Releases already tried and given up on, by info hash — "try a different
   * release" in the player, which is the only way a dead swarm is ever found
   * out: it advertises hundreds of peers, connects to none, and looks exactly
   * like a slow one until you have waited on it.
   *
   * It has to beat every shortcut and not just the search, because each of them
   * is a way back to the same torrent: `cached` still holds the piece or two
   * that did arrive, `prefer` is the hand-pick that chose it, and `heldByName`
   * would adopt it back out of the engine by its name.
   */
  exclude?: string[]
  /**
   * The release this play settled on, the moment it is chosen rather than when
   * it works. Everything after the pick can still fail — a swarm that never
   * sends the film's details, a torrent with no video in it — and without this
   * the caller never learns which release that was, so "try a different one"
   * has nothing to give up on and picks the same one again.
   */
  onPicked?: (release: Release) => void
  /** Storage budget for the pick — see `diskBudget`. Ignored with `magnet`. */
  maxBytes?: number
  /** How big a film this device can keep; a bigger copy loses a tie — see `pickBest`. */
  room?: number
  /** What the caller already knows the release weighs (the picker does), for `streamIf`. */
  bytes?: number
  /**
   * Should a film this many bytes long stream through a buffer rather than
   * download whole — `shouldStream`, bound to this device. Asked only of a
   * torrent the engine doesn't hold yet: once on the size the source gave,
   * because that decides the folder it is added to, and again on the file itself
   * once there is one. Left out, everything downloads — the Download button.
   */
  streamIf?: (bytes: number) => boolean
  /**
   * Prefer releases the player can actually decode. Defaults to what this
   * device plays with, so every caller gets it right without knowing about it.
   */
  compatible?: boolean
  onStep?: (step: string) => void
}): Promise<Started> {
  const step = options.onStep ?? (() => {})
  const skip = new Set((options.exclude ?? []).map(hash => hash.toLowerCase()))
  let magnet = options.magnet ?? ''
  let picked: Release | null = null
  let hint: number | null = null

  // Nothing to add, nothing to fetch, nothing to keep — the link is the stream.
  if (options.url)
    return { id: -1, index: -1, hash: '', url: options.url, torrent: null, stream: false, length: 0, running: false }

  // A file the user already had is the same deal minus the network: no engine,
  // no disk budget, no swarm, and no TMDB round trip on the way in. mpv opens a
  // path exactly as it opens a URL, so nothing downstream needs to know.
  if (options.local && !magnet)
    return { id: -1, index: -1, hash: '', url: options.local, torrent: null, stream: false, length: 0, running: false }

  // A magnet the caller named is a release someone chose by hand, so it beats
  // whatever is already on the disk. Asked before the id lookup below, because
  // skipping that round trip is the point: a film on the disk plays with TMDB
  // unreachable.
  if (!magnet && options.cached && !skip.has(options.cached.hash.toLowerCase())) {
    const { hash, file } = options.cached
    const held = await heldCopy(hash, file)
    // Every byte is here: nothing to search, nobody to ask, nothing to wait for.
    if (held?.ready)
      return playHeld(held, null)
    // Part-way through, the same release still beats searching for another one —
    // a second copy of a film you are half-way through is what that costs.
    if (held) {
      magnet = magnetForHash(hash)
      hint = file
    }
  }

  if (!magnet) {
    const imdbId = typeof options.imdbId === 'function' ? await options.imdbId() : options.imdbId

    // Nothing was filed under this title, but the engine may still be holding it
    // from a pasted magnet or a download the app didn't start. Read after the
    // lookup above, because that is what fills the title in. Adopting beats a
    // search, and is the only thing that works with no sources configured.
    const named = options.named?.()
    const adopted = named?.title
      ? await heldByName(named.title, named.year, options.season, options.episode)
      : null

    if (adopted && !skip.has(adopted.toLowerCase())) {
      magnet = magnetForHash(adopted)
    }
    else {
      if (!imdbId)
        throw new Error($t('TMDB has no IMDb id for this title, so there is nothing to look it up with.'))

      step($t('Searching your sources…'))
      const found = await findReleases(imdbId, options.season, options.episode)
      // Given-up releases are dropped here rather than out of `found`, so the
      // count in the failure below stays what the sources actually returned.
      const best = (list: Release[]) => pickBest(
        list.filter(r => !skip.has(r.hash.toLowerCase())),
        options.maxBytes,
        options.compatible ?? !hasNativePlayer(),
        options.room,
      )
      // Through `pickBest` too, so a picked release its swarm has since left
      // loses to the usual pick rather than hanging.
      const prefer = options.prefer?.toLowerCase()
      picked = (prefer && best(found.filter(r => r.hash.toLowerCase() === prefer))) || best(found)
      if (!picked) {
        throw new Error(found.length
          ? $t('All {count} releases found were cams, dead, or too big for this device.', { count: found.length })
          : $t('Your sources have nothing for this title.'))
      }
      options.onPicked?.(picked)
      // The source resolved this one itself — there is no torrent to add.
      if (picked.url)
        return { id: -1, index: -1, hash: '', url: picked.url, torrent: picked, stream: false, length: 0, running: false }
      magnet = picked.magnet
      hint = picked.fileIdx
    }
  }

  // The engine may already hold whatever we ended up with: the downloads page
  // plays by magnet and never by title, and an adopted download is by definition
  // already there. Re-adding a hash it holds makes librqbit re-open a torrent it
  // is already serving — which is the "fetching metadata" wait a film that
  // finished downloading sat through with every byte of it on the disk.
  const already = await heldCopy(magnetHash(magnet), options.fileIndex ?? hint, options)
  if (already?.ready)
    return playHeld(already, picked)

  // Held, and not finished. Handing the magnet back to the engine was how this
  // used to carry on, and it is a trap: librqbit resolves a magnet's metadata
  // from the swarm even for a hash it is already holding the metadata of, so a
  // release whose seeders have gone takes the add with it — and Play sat on
  // "Fetching metadata from peers…" for ever, with no leash and nothing to press.
  // That is the same dead swarm the player names once a film is up, one step
  // earlier and far worse, because nothing is on screen to explain it.
  //
  // The add was only ever wanted for three things and the torrent can be told
  // all three directly: it already knows its files, its folder is not allowed to
  // change anyway, and starting it is a command of its own. Only a torrent whose
  // metadata has not arrived yet still has to go the long way round, because
  // there is genuinely nothing here to play from.
  if (already?.files.length) {
    const index = options.fileIndex ?? pickVideoFile(already.files, hint, options)
    if (index == null)
      throw new Error($t('That torrent holds no video file.'))
    await limitToFiles(already.id, wantedFiles(already.files, index, true))
    // It may have been paused: by `release` on the way out of the last film, by
    // "only on Wi-Fi", or by a pack left alone while something else played. The
    // add used to be what started it again.
    await torrentAction(already.id, 'start').catch(() => {})
    return {
      id: already.id,
      index,
      hash: already.hash,
      url: '',
      torrent: picked,
      stream: isStream(already.folder),
      length: already.files[index]?.length ?? 0,
      running: already.running,
    }
  }

  // A torrent the engine already holds stays what it was — a download goes on
  // downloading, a stream is still in the streams folder — so only a new one is
  // asked, and asked before it is added: the answer is the folder it goes to.
  const early = !already && !!options.streamIf?.(options.bytes ?? picked?.bytes ?? 0)

  step($t('Fetching metadata from peers…'))
  const dir = early ? streamDir : downloadDir
  const known = already ? null : options.fileIndex ?? hint
  // A source's index that is out of range fails the whole add.
  const added = await addTorrent(magnet, dir, early, known)
    .catch(e => known == null ? Promise.reject(e) : addTorrent(magnet, dir, early))
  const files = added.details.files ?? []
  const index = options.fileIndex ?? pickVideoFile(files, hint, options)
  if (index == null)
    throw new Error($t('That torrent holds no video file.'))

  // The subtitles this release ships come down with the video: a few hundred KB
  // each, and the engine only serves a file it was told to download.
  await limitToFiles(added.id, wantedFiles(files, index, !!already))

  // Asked again now the file is known, for a size no source gave — it is
  // already in the download folder, so a stream that isn't is only windowed,
  // and goes when the player does.
  const length = files[index]?.length ?? 0
  const stream = already ? isStream(already.folder) : early || !!options.streamIf?.(length)
  return { id: added.id, index, hash: added.details.info_hash, url: '', torrent: picked, stream, length, running: !!already?.running }
}

export function magnetForHash(hash: string) {
  return magnetFor(hash, hash)
}

// --- Disk budget --------------------------------------------------------------
// A watched torrent is a cache, not a library: the engine keeps every byte it
// ever downloaded, and on a 64 GB TV two 4k films fill the device. So the cache
// gets a byte budget (not a torrent count — one 4k remux is thirty episodes)
// and the least recently played torrents are deleted once it's exceeded.

/** Free space that stays free whatever we're doing, so the device keeps working. */
const RESERVE_MIN = 3 * 1024 ** 3
const RESERVE_MAX = 20 * 1024 ** 3

export interface DiskSpace {
  free: number
  total: number
}

/**
 * How many bytes the torrent cache may hold. `used` is what it holds now: the
 * disk's `free` excludes that, and the cache is allowed to reuse its own space.
 * `cap` is the user's own ceiling in bytes, 0 for "whatever the disk allows".
 *
 * An unreadable disk gives no budget at all (Infinity) — never guess a limit
 * and start deleting films off the back of it.
 */
export function diskBudget(disk: DiskSpace | null, used: number, cap = 0) {
  if (!disk?.total)
    return Number.POSITIVE_INFINITY
  const reserve = Math.min(Math.max(disk.total * 0.1, RESERVE_MIN), RESERVE_MAX)
  const room = Math.max(0, disk.free + used - reserve)
  return cap > 0 ? Math.min(cap, room) : room
}

// --- Streaming ----------------------------------------------------------------
// A film that won't fit, or a device that shouldn't keep films at all, streams:
// the engine fetches a window around what the player is reading and forgets what
// has fallen out of it (src-tauri/src/buffer.rs), so the disk only ever holds the
// buffer. Everything here is the policy; the engine only does as it's told.

/**
 * Under this much room for films the drive is a buffer, not a library: a film or
 * two fills it, and every play after that evicts the last. So nothing is kept
 * whole there at all — the 2 GB of a TV box's own storage is exactly this case.
 */
export const MIN_LIBRARY = 10 * 1024 ** 3

/** What Settings → Storage offers. */
export type PlayMode = 'auto' | 'stream'

/** How much this device can keep: the three numbers `shouldStream` weighs. */
export interface Room {
  /** Room for films, the user's cap included — `diskBudget`. */
  budget: number
  /** The same without that cap: what the drive itself could hold. */
  drive: number
  /** The most one file on that drive may be (FAT32's 4 GiB), `Infinity` for none. */
  fileLimit: number
}

/**
 * Stream a film this many bytes long through a buffer, rather than download it?
 *
 * `auto` keeps whatever this device can: a film that fits the budget — once
 * everything played longer ago is evicted, which is what the budget already
 * counts — downloads whole, and one that doesn't streams. So does every film on
 * a drive too small to be a library (`MIN_LIBRARY`), measured without the
 * user's cap: a cap is about how much to spend, not about the drive being tiny.
 * `stream` never keeps a film at all.
 *
 * An unknown size (0) is taken to fit, and an unreadable disk — an infinite
 * budget — never streams: the same "don't guess a limit" `diskBudget` holds to.
 */
export function shouldStream(bytes: number, mode: PlayMode, room: Room) {
  return mode === 'stream' || room.drive < MIN_LIBRARY || bytes > Math.min(room.budget, room.fileLimit)
}

/** Free space a buffer leaves alone, so the device keeps working around it. */
const BUFFER_RESERVE = 1024 ** 3
/** The least a stream fetches ahead: librqbit's own default, seconds of even a remux. */
const MIN_AHEAD = 32 * 1024 ** 2
/**
 * How far past the picture the player's own cache reads — mpv's default
 * `demuxer-max-bytes`, and more than ExoPlayer's 50 seconds. The engine only
 * sees the reader, so two minutes kept behind what is on screen is two minutes
 * behind the reader plus this.
 */
const READAHEAD = 150 * 1024 ** 2
/** What a film of no known length is taken to run for, until the player says. */
const FEATURE = 2 * 3600

/**
 * The window a streamed film keeps on the disk, in bytes. `ahead` and `behind`
 * are the settings' seconds, turned into bytes at the film's own average
 * bitrate — which is the only one there is before it plays, and near enough
 * after — and held to what the drive can spare. Ahead wins that argument: it is
 * what keeps the picture moving, where behind only saves a rewind a refetch.
 *
 * `free` is the drive's free space plus whatever the stream already holds, which
 * it may reuse.
 */
export function bufferWindow(o: { length: number, duration: number, ahead: number, behind: number, free: number }) {
  const rate = o.length / (o.duration || FEATURE)
  const room = Math.max(0, o.free - BUFFER_RESERVE)
  const ahead = Math.max(MIN_AHEAD, Math.min(o.ahead * rate, room * 0.75))
  const behind = Math.max(0, Math.min(o.behind * rate + READAHEAD, room - ahead))
  return { ahead: Math.round(ahead), behind: Math.round(behind) }
}

/** All eviction needs of a torrent: what it is, and what it costs on disk. */
type Cached = Pick<EngineTorrent, 'id' | 'info_hash'> & { stats?: { progress_bytes: number } }

export function usedBytes(torrents: Cached[]) {
  return torrents.reduce((n, t) => n + (t.stats?.progress_bytes ?? 0), 0)
}

/**
 * Which torrents to delete to get back under budget. Oldest `touched` first
 * (when it was last played, or first seen), so tonight's episode outlives the
 * film you watched last month. `keep` is what's playing right now.
 *
 * No pinning — everything here is treated as a cache. If someone
 * wants an offline library, that's a "keep" flag on the torrent and one more
 * `filter` below.
 */
export function planEviction(
  torrents: Cached[],
  budget: number,
  keep: number[],
  touched: Record<string, number>,
) {
  let used = usedBytes(torrents)
  if (used <= budget)
    return []

  const drop: number[] = []
  const oldest = [...torrents].sort((a, b) => (touched[a.info_hash] ?? 0) - (touched[b.info_hash] ?? 0))
  for (const t of oldest) {
    if (used <= budget)
      break
    if (keep.includes(t.id))
      continue
    drop.push(t.id)
    used -= t.stats?.progress_bytes ?? 0
  }
  return drop
}

/**
 * "Only download on Wi-Fi", applied to what is running right now.
 *
 * `running` is every torrent still pulling bytes and `keep` those being
 * watched — playback is something the user just asked for on this network, so it
 * is never held back; the toggle is about downloads nobody is waiting for.
 *
 * `held` is what earlier calls stopped, and the only thing a return to Wi-Fi
 * starts again: a torrent the *user* paused has to stay paused. It accumulates
 * because a paused torrent drops out of `running` on the very next poll.
 */
export function planNetwork(running: number[], keep: number[], held: number[], stop: boolean) {
  if (!stop)
    return { pause: [], start: held, held: [] }

  const pause = running.filter(id => !keep.includes(id))
  return { pause, start: [], held: [...new Set([...held, ...pause])] }
}

/**
 * What leaving the player does to the torrent it played: put back what it found.
 *
 * A stream is deleted, which is the whole of what makes it one. A download the
 * play started is paused — an unwatched torrent has no reason to keep pulling —
 * or deleted once `watched` (to the end, by someone who keeps none of those).
 * One that was already `running` when Play was pressed is left downloading and
 * never deleted: a film somebody pressed Download on first, or a season pack,
 * which reads as watched on the one episode filed under it with the rest of it
 * still coming down. A finished one is left seeding.
 */
export function planRelease(t: { stream: boolean, finished: boolean, running: boolean, watched: boolean }) {
  if (t.stream || (t.watched && !t.running))
    return 'delete'
  return t.finished || t.running ? null : 'pause'
}

export function bytesText(n: number) {
  if (!n)
    return '0 B'
  const i = Math.floor(Math.log(n) / Math.log(1024))
  return `${(n / 1024 ** i).toFixed(1)} ${['B', 'KB', 'MB', 'GB', 'TB'][i]}`
}
