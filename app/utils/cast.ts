/**
 * Casting — putting what this device is playing on another Ventic on the same
 * network.
 *
 * The thing that travels is a **URL**, never a torrent, so the receiving device
 * plays it down the path a debrid link or a live channel already takes
 * (`?url=` in pages/watch.vue). Nothing about playback, progress, subtitles or
 * the library needed a second implementation, and the film is not fetched
 * twice — which matters most on the device most likely to be receiving one: a
 * TV box has no room for a second copy of anything.
 *
 * Where those bytes come from is `cast_share` in src-tauri/src/cast.rs: a
 * second, **read-only** copy of the torrent engine's HTTP API bound to the LAN.
 * The engine's real API stays on 127.0.0.1 — it can add and delete torrents.
 *
 * Nothing here leaves the local network and there is no server in the middle,
 * which is the same answer the library gives to syncing. Devices are found by
 * asking every address on this subnet whether it is a Ventic; acting on what
 * one says needs the pairing code shown on its own screen.
 */
import type { Television } from './dlna'
import { invoke } from '@tauri-apps/api/core'
import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
// Named imports rather than the app's auto-imports: `bun run check:cast` loads
// this file with no Nuxt around it (see scripts/check-cast.ts).
import { xtreamUrl } from './iptv'
import { ENGINE, httpUrl, normalizeSource } from './torrents'

/**
 * For everything said to another device. None of ours ever redirects, and what
 * answers may not be ours: followed, a 307 from somebody on this network would
 * post an order to the engine's own port, which takes them from this machine.
 */
const DIRECT = { maxRedirections: 0 } as const

/** Where a device listens for play commands — `RECEIVER_PORT` in cast.rs. */
export const CAST_PORT = 3232

/**
 * Where this device serves the film from while a cast lasts — `MIRROR_PORT` in
 * cast.rs. Named here because it is the port a firewall has to let *in*, and
 * that is what the failure below has to tell people.
 */
export const MIRROR_PORT = 3231

/** A Ventic that answered a probe, or a television that has none. */
export interface CastDevice {
  /** What it calls itself, as the other device's settings screen named it. */
  name: string
  address: string
  /** Set on a television's own player, which is spoken to in another language: see utils/dlna.ts. */
  tv?: Television
}

/** A play command, as `Play` in cast.rs deserialises it. */
export interface CastPlay {
  url: string
  /** 'movie' | 'tv', or '' for something with no TMDB identity at all. */
  kind: string
  id: string
  season: number
  episode: number
  title: string
  /** Seconds to resume at — where this device had got to. */
  position: number
  /** How long the film runs, which only a television wants to be told. */
  duration?: number
  /**
   * The film's video codec as the sending player names it (mpv's `av1`), or
   * empty where it couldn't tell — which is never refused. See `cannotDecode`.
   */
  video?: string
  subtitle?: CastSubtitle
}

/**
 * The subtitles the sending player had on, so the film arrives with the same
 * ones at the same timing rather than whatever this device's own search would
 * pick — and a file that cost a download, without a second one. Absent from a
 * sender older than this, which leaves the choice to the receiver as before.
 */
export interface CastSubtitle {
  /** It had them off. */
  off?: boolean
  /** A track inside the video file, which is the same file on both ends. */
  track?: { lang?: string, title?: string }
  /** Or a file, by its text: the receiver neither searches for it nor fetches it. */
  file?: { lang: string, name?: string, text: string }
  /** mpv's sub-delay and sub-speed: an auto-sync done once is done for both. */
  delay?: number
  speed?: number
  /** "[door creaks]" is hidden here. Another Ventic goes by its own setting; a television has none. */
  hideCaptions?: boolean
}

/**
 * The video codecs this device has no decoder for, by mpv's names for them —
 * what a sender reads off its own player, and what `play` in cast.rs refuses
 * while the sender is still on screen to say so. Played anyway, the film was
 * sound over a black screen on a television across the room.
 *
 * `decoders` is `deviceCodecs()`: only Android can be missing one, since mpv
 * brings its own, and null — everywhere else — refuses nothing. A codec not
 * named here is never refused either, because not knowing must not be what
 * stops a film.
 *
 * ponytail: the two a release realistically arrives in and a device
 * realistically lacks — AV1 on an older TV, HEVC on a cheap phone. Another is
 * a row: mpv's name, and the type MediaCodec lists it under.
 */
export function cannotDecode(decoders: Set<string> | null): string[] {
  const TYPES: Record<string, string> = { av1: 'video/av01', hevc: 'video/hevc' }
  return decoders ? Object.keys(TYPES).filter(name => !decoders.has(TYPES[name]!)) : []
}

/**
 * What the device playing a cast film says back to the one that sent it, as
 * `Watching` in cast.rs deserialises it: which film, and how far into it.
 */
export type CastWatching = Pick<CastPlay, 'kind' | 'id' | 'season' | 'episode' | 'position'> & { duration: number }

/**
 * The stream URL to hand the other device.
 *
 * The engine's own address is the loopback one, which on the receiving device
 * means *its* engine — so it has to be swapped for the mirror's before it is
 * sent anywhere. A link is already a URL that any device can fetch.
 */
export function castUrl(src: string, base: string): string {
  if (src.startsWith(ENGINE))
    return base + src.slice(ENGINE.length)

  // A debrid link or a live channel: the other device fetches it from wherever
  // this one would have, and needs nothing from us but the address.
  if (!isPath(src))
    return src

  // A file on this machine's own disk (see LocalFileButton), served by the
  // mirror beside the torrents — `/upnp` is where librqbit mounts a router of
  // ours (see `shared_file` in cast.rs). Only the name travels, for the other
  // player to read an extension off: the path goes to `cast_share` instead.
  return `${base}/upnp/file/${encodeURIComponent(src.split(/[\\/]/).pop()!)}`
}

/** A path on this machine's own disk rather than a URL — see LocalFileButton. */
function isPath(src: string) {
  return !/^https?:\/\//i.test(src)
}

/**
 * Every address on this device's subnet, itself left out.
 *
 * ponytail: a /24, which is what a home network is. A /16 is 65k probes and
 * would want mDNS instead — the address field on the dialog covers it until
 * somebody actually has one.
 */
export function subnet(ip: string): string[] {
  const parts = ip.split('.')
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255))
    return []

  const prefix = parts.slice(0, 3).join('.')
  return Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`).filter(address => address !== ip)
}

/** A fresh pairing code. Four digits: it is read off a television. */
export function newCode() {
  return String(Math.floor(Math.random() * 10_000)).padStart(4, '0')
}

/**
 * What the phone's form sends, as `Setup` in cast.rs deserialises it — and what
 * lands on `ui.pending` while the screen it arrived on asks about it.
 *
 * A `ventic://` link stages one of these too (see plugins/deeplink.client.ts):
 * both are somebody else's address arriving from outside, and neither is kept
 * without a yes.
 */
export interface CastSetup {
  kind: SetupKind
  url: string
  /** Only the two kinds that have a login carry these. */
  user?: string
  pass?: string
  /** And only `subtitles` these: the user's own API keys, in place of an address. */
  subsource?: string
  subdl?: string
}

/** The things worth typing on a phone, each landing somewhere different. */
export type SetupKind = 'source' | 'playlist' | 'xtream' | 'sync' | 'subtitles'

/** A key as a dialog read across a room shows it: enough to tell which, not enough to use. */
function masked(key: string) {
  return key.length > 10 ? `${key.slice(0, 4)}…${key.slice(-4)}` : '…'
}

/**
 * What a submitted form actually turns into, or '' when it is nothing this app
 * can use.
 *
 * One function rather than a branch in the dialog, because it answers two
 * questions at once: whether to offer the Add button at all, and what to *show*
 * — an addon URL is trimmed, an Xtream login becomes the API address, and both
 * are worth reading before they are agreed to.
 */
export function setupValue(setup: CastSetup): string {
  const url = setup.url.trim()
  switch (setup.kind) {
    case 'subtitles':
      return [setup.subsource?.trim() && `SubSource ${masked(setup.subsource.trim())}`, setup.subdl?.trim() && `SubDL ${masked(setup.subdl.trim())}`]
        .filter(Boolean)
        .join(' · ')
    case 'source':
      return normalizeSource(url)
    case 'xtream':
      return xtreamUrl(url, setup.user ?? '', setup.pass ?? '') ?? ''
    // The same test the playlist box in settings/sources.vue applies to what is
    // typed there — one function, so the two cannot come to disagree about what
    // an address is.
    default:
      return httpUrl(url)
  }
}

/**
 * Where the phone is pointed. The code rides in the query so nobody reads four
 * digits off a television and types them in — the box on the form is for
 * somebody who typed the address instead of scanning it.
 */
export function setupUrl(address: string, code: string): string {
  return `http://${address}:${CAST_PORT}/${code ? `?c=${encodeURIComponent(code)}` : ''}`
}

/**
 * The query a received command turns into. The receiving device's player is
 * driven entirely by the route, so this is the whole of "act on a cast".
 */
export function castRoute(play: CastPlay): Record<string, string> {
  const query: Record<string, string> = { url: play.url }
  if (play.kind)
    query.type = play.kind
  if (play.id)
    query.id = play.id
  if (play.season)
    query.s = String(play.season)
  if (play.episode)
    query.e = String(play.episode)
  if (play.title)
    query.title = play.title
  // Under a second is the start of the film, and `t=0` would only take a seek
  // the player was not going to make anyway.
  if (play.position >= 1)
    query.t = String(Math.floor(play.position))
  return query
}

// --- Talking to the other device ----------------------------------------------
// Through tauri-plugin-http, not the webview's fetch: another device on the LAN
// sends no `Access-Control-Allow-Origin` either (see utils/iptv.ts).

/**
 * Is there a Ventic at this address? Its name if so, null for anything else.
 *
 * `signal` is the sweep being called off, and it has to reach the request rather
 * than only the loop around it: a probe that is already in flight is a request
 * Rust is still holding, and "stop looking, I've picked one" has to mean the
 * connections stop too (see `start` in CastButton).
 */
export async function probeDevice(address: string, timeout = 700, signal?: AbortSignal): Promise<CastDevice | null> {
  // The two reasons a probe ends, as one signal. `AbortSignal.any` says this in
  // a line and is deliberately not used: the oldest webview this bundle targets
  // is Chrome 111 (see boot-diagnostics), and it landed in 116.
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), timeout)
  const called = () => stop.abort()
  signal?.addEventListener('abort', called)
  try {
    const res = await tauriFetch(`http://${address}:${CAST_PORT}/ventic`, {
      ...DIRECT,
      connectTimeout: timeout,
      signal: stop.signal,
    })
    if (!res.ok)
      return null

    // Anything at all can be listening on a port, and a printer that answers
    // with 200 and a page of HTML is not something to offer as a television.
    const body = await res.json() as { app?: string, name?: string }
    return body?.app === 'ventic' ? { address, name: body.name || address } : null
  }
  catch {
    return null
  }
  finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', called)
  }
}

/**
 * Ask every address on the subnet, reporting each Ventic as it answers rather
 * than at the end — the first one usually replies in well under a second, and a
 * list that fills in is the difference between "searching" and "broken".
 */
export async function findDevices(self: string, onFound: (device: CastDevice) => void, signal?: AbortSignal) {
  const addresses = subnet(self)
  let next = 0

  // ponytail: 32 at a time. A phone will queue all 254 happily enough and then
  // time every one of them out together, which reads as finding nothing.
  const workers = Array.from({ length: Math.min(32, addresses.length) }, async () => {
    while (next < addresses.length && !signal?.aborted) {
      const device = await probeDevice(addresses[next++]!, 700, signal)
      if (device && !signal?.aborted)
        onFound(device)
    }
  })
  await Promise.all(workers)
}

/** Is this a URL this device is serving, rather than one anybody can fetch? */
export function mirrored(url: string) {
  try {
    return new URL(url).port === String(MIRROR_PORT)
  }
  catch {
    return false
  }
}

/**
 * The torrent and file a cast mirror's stream URL names, and the mirror to ask
 * about them: the sending device's engine, read-only, which answers the same
 * `GET /torrents/{id}` ours does. Null for anything that isn't a mirror — our
 * own engine's URLs are `streamParts`', and its ids mean nothing over there.
 */
export function mirrorParts(url: string) {
  const m = mirrored(url) ? /\/torrents\/(\d+)\/stream\/(\d+)/.exec(url) : null
  return m ? { engine: new URL(url).origin, id: Number(m[1]), index: Number(m[2]) } : null
}

/** Why a cast didn't happen, and the one-line fix where there is one. */
export interface CastProblem {
  message: string
  /**
   * A command to paste, for the failure that has one. Only the firewall case
   * does, and only on Linux — see `cast_firewall_hint` in cast.rs for why that
   * is the platform with a hole to plug rather than a dialog to click.
   */
  command?: string
}

/** Null when the other device took it, otherwise why it didn't. */
export async function sendPlay(device: CastDevice, code: string, play: CastPlay): Promise<CastProblem | null> {
  try {
    const res = await tauriFetch(`http://${device.address}:${CAST_PORT}/ventic/play`, {
      ...DIRECT,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...play, code }),
      connectTimeout: 4000,
      signal: AbortSignal.timeout(8000),
    })
    if (res.status === 403)
      return { message: $t('That code doesn\'t match the one on the other device.') }

    // The other device took the command and then couldn't open the film (see
    // `reachable` in cast.rs). When the film is ours to serve, that is nearly
    // always this machine's own firewall: 3231 is an inbound port here, and a
    // dropped connection is the one failure the sending device cannot see for
    // itself. Said here, on the screen belonging to the machine that has the
    // firewall, rather than left to a television across the room — and said
    // with the command, because a rule nobody can remember the syntax of is a
    // rule nobody adds.
    if (res.status === 502) {
      return mirrored(play.url)
        ? {
            message: $t('{device} couldn\'t reach this device. A firewall here is blocking port {port}.', { device: device.name, port: MIRROR_PORT }),
            command: await firewallHint(),
          }
        : { message: $t('{device} couldn\'t open that link. It may have expired, or that device may have no connection of its own.', { device: device.name }) }
    }

    // It has no decoder for the picture (see `cannotDecode`), which is worth
    // knowing here, where another release can still be picked, rather than as
    // sound over black on the other screen.
    if (res.status === 415)
      return { message: $t('{device} has no decoder for this film\'s {codec} video, so it would play as sound over a black screen. A 1080p x264 release plays anywhere.', { device: device.name, codec: play.video?.toUpperCase() }) }
    return res.ok ? null : { message: $t('The other device refused the film.') }
  }
  catch {
    return { message: $t('Couldn\'t reach that device.') }
  }
}

/**
 * Serve `src` to the network and tell `target` to play it. Null once it is
 * playing there — the Cast button, and the next episode the other device asked
 * for (see `cast` in pages/watch.vue).
 */
export async function castFilm(target: CastTarget, src: string, play: Omit<CastPlay, 'url'>): Promise<CastProblem | null> {
  // Fetched when a set is picked: this file is on the way to the first page, and
  // most installs never cast to one.
  if (target.tv)
    return (await import('./dlna')).castToTelevision(target, src, play)
  const base = await shareEngine(true, src, target.code)
  if (!base)
    return { message: $t('This device couldn\'t start serving the film to the network.') }
  return sendPlay(target, target.code, { ...play, url: castUrl(src, base) })
}

/**
 * Tell the device a film was cast from how far it has got (`progress`), or ask
 * it for the next episode (`next`) — see `reply` in cast.rs. `from` is that
 * device's mirror, and `code` the one this device answers to, which is the code
 * it was cast with.
 */
export async function castBack(from: string, code: string, what: 'progress' | 'next', watching: CastWatching): Promise<CastProblem | null> {
  try {
    const res = await tauriFetch(`${from}/upnp/${what}`, {
      ...DIRECT,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...watching, code }),
      connectTimeout: 3000,
      signal: AbortSignal.timeout(5000),
    })
    return res.ok ? null : { message: $t('The other device refused the film.') }
  }
  catch {
    return { message: $t('Couldn\'t reach that device.') }
  }
}

/** Take it back: tell the other device to leave the player. */
export async function sendStop(device: CastDevice, code: string): Promise<CastProblem | null> {
  try {
    const res = await tauriFetch(`http://${device.address}:${CAST_PORT}/ventic/stop`, {
      ...DIRECT,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
      connectTimeout: 3000,
      signal: AbortSignal.timeout(5000),
    })
    if (res.status === 403)
      return { message: $t('That code doesn\'t match the one on the other device.') }
    return res.ok ? null : { message: $t('{device} didn\'t stop. Stop the film there yourself.', { device: device.name }) }
  }
  catch {
    return { message: $t('{device} didn\'t answer. Stop the film there yourself.', { device: device.name }) }
  }
}

/**
 * Everything about the device being cast to, as it is remembered between
 * screens — the address to reach it at and the code it answers to.
 */
export interface CastTarget extends CastDevice {
  code: string
}

/**
 * Take the film back: stop the other device, then stop serving it to the
 * network.
 *
 * One function because there are two places to press Stop — the player, and
 * Settings → Network* once the player has been left — and a Stop that only did
 * half the job from one of them is the bug this replaced. Leaving the player is
 * the ordinary way to use a cast (the whole point is putting the phone down),
 * so the durable copy of who is playing it lives in settings, not on the page.
 *
 * Stops sharing whatever the other device said, including nothing at all: the
 * mirror going down is what ends the film for a television that never heard,
 * and leaving a port open because a switched-off TV didn't answer is worse than
 * either.
 */
export async function stopCast(target: CastTarget | null): Promise<CastProblem | null> {
  const problem = target?.tv
    ? await import('./dlna').then(m => m.televisionStop(target.tv!)).then(() => null, () => ({ message: $t('{device} didn\'t answer. Stop the film there yourself.', { device: target.name }) }))
    : target ? await sendStop(target, target.code) : null
  await shareEngine(false).catch(() => {})
  return problem
}

// --- This device --------------------------------------------------------------

/** This device's own LAN address, or '' where it has none. */
export async function castAddress(): Promise<string> {
  return await invoke<string | null>('cast_address').catch(() => null) ?? ''
}

/**
 * Start or stop serving this device's engine, read-only, to the network.
 * Returns the base URL another device streams from, '' once stopped.
 *
 * On for as long as a cast lasts and no longer — it has to outlive the player
 * page (the whole point is putting the phone down), but leaving it up for the
 * session would keep the film readable by the network long after it stopped
 * being played, and on Android would hold a wake lock with it.
 *
 * `src` is what is being cast. A file from this disk is the one thing the
 * mirror has to be *told* about: it serves that path and no other, until the
 * next cast or the stop replaces it. `code` is the one the device it goes to
 * answers to — what that device says back has to carry it (see `castBack`).
 */
export async function shareEngine(enable: boolean, src = '', code = ''): Promise<string> {
  return await invoke<string | null>('cast_share', { enable, file: src && isPath(src) ? src : null, code }) ?? ''
}

/**
 * A ready-to-paste command that opens the mirror port on this machine, or ''
 * where the platform doesn't need one. Only asked for once a cast has actually
 * been refused, so nothing goes looking for a firewall that isn't in the way.
 */
export async function firewallHint(): Promise<string> {
  return await invoke<string | null>('cast_firewall_hint').catch(() => null) ?? ''
}

/** Is this device serving its engine to the network right now? */
export async function sharingEngine(): Promise<boolean> {
  return await invoke<boolean>('cast_sharing').catch(() => false)
}

/**
 * Start or stop answering play commands from other devices. `cannot` is what
 * this device turns away — see `cannotDecode`.
 */
export async function receiveCasts(enable: boolean, name: string, code: string, cannot: string[]): Promise<void> {
  await invoke('cast_receive', { enable, name, code, cannot })
}
