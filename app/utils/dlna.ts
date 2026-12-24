/**
 * Playing a film on a television that has no Ventic on it.
 *
 * Nearly every television can be told over the network to open a URL: DLNA's
 * AVTransport, which is a handful of XML messages posted to an address the set
 * describes itself at. The film is served to it by the mirror a cast already
 * uses (see src-tauri/src/dlna.rs for the finding and the serving), so what is
 * here is the conversation.
 *
 * It is a worse player than a Ventic and it can't be helped from this end:
 * what it decodes is whatever it was built with, it keeps no progress, and it
 * tells nobody anything unless asked. Hence the television store, which asks.
 *
 * Everything a set says about itself is somebody else's text. It is read with
 * expressions rather than a DOM parser because `bun run check:cast` runs this
 * against a television made of a few strings, and there is no DOM there.
 */
import type { CastDevice, CastPlay, CastProblem, CastSubtitle } from './cast'
import { invoke } from '@tauri-apps/api/core'
import { firewallHint, MIRROR_PORT, shareEngine } from './cast'
import { parseCues, stripCaptions } from './subtitles'
import { streamParts, torrentDetails } from './torrents'

/** What there is to know to drive one, kept with the device it was found on. */
export interface Television {
  /** What it calls itself for good: its address is the router's to change. */
  udn: string
  /** Where play, pause and seek are posted. */
  control: string
  /** Where it says what it takes. A few sets have none. */
  formats?: string
}

const TRANSPORT = 'urn:schemas-upnp-org:service:AVTransport:1'
const CONNECTION = 'urn:schemas-upnp-org:service:ConnectionManager:1'

/** The same line dlna.rs puts in its headers — see `FEATURES` there. */
export const FEATURES = 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000'

// --- Its XML ------------------------------------------------------------------

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&apos;' }

export function escapeXml(text: string) {
  return text.replace(/[&<>"']/g, c => ENTITIES[c]!)
}

function unescapeXml(text: string) {
  return text
    .replace(/&#(x?)([0-9a-f]+);/gi, (all, hex: string, digits: string) => {
      const code = Number.parseInt(digits, hex ? 16 : 10)
      return code <= 0x10FFFF ? String.fromCodePoint(code) : all
    })
    .replace(/&(?:lt|gt|quot|apos);/g, entity => Object.keys(ENTITIES).find(c => ENTITIES[c] === entity)!)
    // Last, or "&amp;lt;" would come out as "<".
    .replace(/&amp;/g, '&')
}

/** The text of the first such element, whatever namespace prefix it wears. */
export function xmlText(xml: string, tag: string) {
  const m = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}\\s*>`).exec(xml)
  return m ? unescapeXml(m[1]!.trim()) : ''
}

/**
 * What a device says it is, or null for one that isn't a player. `location` is
 * where the description was read, and every address in it has to be on that same
 * machine: these are addresses this app goes on to post to.
 */
export function readDescription(xml: string, location: string): CastDevice | null {
  const at = new URL(location)
  const address = (service: string) => {
    const block = xml.match(/<service>[\s\S]*?<\/service>/g)?.find(s => xmlText(s, 'serviceType').includes(`:service:${service}:`))
    const path = block && xmlText(block, 'controlURL')
    if (!path)
      return ''
    try {
      const url = new URL(path, xmlText(xml, 'URLBase') || location)
      return url.hostname === at.hostname && url.protocol === 'http:' ? url.href : ''
    }
    catch {
      return ''
    }
  }

  const control = address('AVTransport')
  if (!control)
    return null
  return {
    name: xmlText(xml, 'friendlyName') || at.hostname,
    address: at.hostname,
    tv: { udn: xmlText(xml, 'UDN') || control, control, formats: address('ConnectionManager') || undefined },
  }
}

/** The MIME types in a `GetProtocolInfo` answer that it can fetch over HTTP. */
export function readFormats(answer: string) {
  return new Set([...xmlText(answer, 'Sink').matchAll(/http-get:[^:,]*:([^:,]+):/g)].map(m => m[1]!.toLowerCase()))
}

/** "0:20:15.500" as seconds, and 0 for the ways of saying it doesn't know. */
export function readClock(text: string) {
  const m = /^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)/.exec(text)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0
}

export function clock(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds))
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60].map(n => String(n).padStart(2, '0')).join(':')
}

// --- What it is told ----------------------------------------------------------

/**
 * What a file is called, by its extension. More than one where sets disagree:
 * the name has to be one the set lists, or it refuses a file it plays perfectly
 * well off a USB stick.
 */
const TYPES: Record<string, string[]> = {
  mkv: ['video/x-matroska', 'video/x-mkv', 'video/matroska'],
  mp4: ['video/mp4', 'video/x-mp4'],
  m4v: ['video/mp4', 'video/x-m4v'],
  mov: ['video/quicktime', 'video/mp4'],
  webm: ['video/webm', 'video/x-matroska'],
  avi: ['video/x-msvideo', 'video/avi', 'video/x-divx', 'video/divx', 'video/vnd.avi'],
  ts: ['video/mp2t', 'video/vnd.dlna.mpeg-tts', 'video/mpeg'],
  mpg: ['video/mpeg'],
  wmv: ['video/x-ms-wmv'],
}
const SAME: Record<string, string> = { mpeg: 'mpg', m2ts: 'ts', mts: 'ts', divx: 'avi' }

/** The file's extension, as one of `TYPES`. Matroska is what a release nearly always is. */
export function extension(name: string) {
  const own = /\.(\w+)$/.exec(name)?.[1]?.toLowerCase() ?? ''
  const known = SAME[own] ?? own
  return known in TYPES ? known : 'mkv'
}

export function mimeFor(ext: string, formats: Set<string>) {
  const names = TYPES[ext] ?? TYPES.mkv!
  return names.find(name => formats.has(name)) ?? names[0]!
}

/**
 * The subtitles that were on screen here, as SubRip a television can read, or ''
 * where it is none of this file's business: they were off, or they are a track
 * inside the film, which the set finds for itself and offers in its own menu.
 *
 * The delay and the speed go into the times, since there is nobody at the other
 * end to tell about either — `start * speed + delay`, as mpv has it.
 */
export function subRip(subtitle?: CastSubtitle) {
  const { file, delay = 0, speed = 1, hideCaptions } = subtitle ?? {}
  if (!file)
    return ''
  const stamp = (at: number) => {
    const ms = Math.max(0, Math.round((at * speed + delay) * 1000))
    return `${clock(ms / 1000)},${String(ms % 1000).padStart(3, '0')}`
  }
  return parseCues(file.text)
    .map(cue => ({ ...cue, text: hideCaptions ? stripCaptions(cue.text) : cue.text }))
    .filter(cue => cue.text && cue.end * speed + delay > 0)
    .map((cue, i) => `${i + 1}\r\n${stamp(cue.start)} --> ${stamp(cue.end)}\r\n${cue.text.replace(/\n/g, '\r\n')}\r\n`)
    .join('\r\n')
}

/** The film as the set is told about it. Every maker reads the subtitles from somewhere else, so they are in all of those places. */
export function describeFilm(film: { url: string, mime: string, title: string, size?: number, duration?: number, subtitle?: string }) {
  const srt = film.subtitle && escapeXml(film.subtitle)
  const res = [
    `protocolInfo="http-get:*:${film.mime}:${FEATURES}"`,
    film.size ? `size="${film.size}"` : '',
    film.duration ? `duration="${clock(film.duration)}.000"` : '',
    srt ? `pv:subtitleFileType="SRT" pv:subtitleFileUri="${srt}"` : '',
  ].filter(Boolean).join(' ')

  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/"'
    + ' xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:sec="http://www.sec.co.kr/" xmlns:pv="http://www.pv.com/pvns/">'
    + `<item id="1" parentID="0" restricted="1"><dc:title>${escapeXml(film.title)}</dc:title>`
    + '<upnp:class>object.item.videoItem.movie</upnp:class>'
    + `<res ${res}>${escapeXml(film.url)}</res>${
      srt ? `<res protocolInfo="http-get:*:text/srt:*">${srt}</res><sec:CaptionInfo sec:type="srt">${srt}</sec:CaptionInfo><sec:CaptionInfoEx sec:type="srt">${srt}</sec:CaptionInfoEx>` : ''
    }</item></DIDL-Lite>`
}

// --- Talking to it ------------------------------------------------------------

/** What a set answered instead of doing as it was told. */
export class Refused extends Error {
  constructor(public code: number, message: string) {
    super(message)
  }
}

/** Through Rust, and not through the plugin the other casts use — see `dlna_request`. */
async function request(url: string, action?: string, body?: string): Promise<{ status: number, body: string }> {
  if ('__TAURI_INTERNALS__' in globalThis)
    return invoke('dlna_request', { url, action, body })
  const res = await fetch(url, body ? { method: 'POST', body, headers: { 'content-type': 'text/xml; charset="utf-8"', 'soapaction': `"${action}"` } } : {})
  return { status: res.status, body: await res.text() }
}

async function order(url: string, service: string, action: string, args: Record<string, string | number> = {}) {
  const inside = Object.entries(args).map(([name, value]) => `<${name}>${escapeXml(String(value))}</${name}>`).join('')
  const answer = await request(url, `${service}#${action}`, '<?xml version="1.0" encoding="utf-8"?>'
    + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
    + `<u:${action} xmlns:u="${service}">${inside}</u:${action}></s:Body></s:Envelope>`)
  if (answer.status !== 200)
    throw new Refused(Number(xmlText(answer.body, 'errorCode')) || answer.status, xmlText(answer.body, 'errorDescription'))
  return answer.body
}

function transport(tv: Television, action: string, args: Record<string, string | number> = {}) {
  return order(tv.control, TRANSPORT, action, { InstanceID: 0, ...args })
}

export const televisionPlay = (tv: Television) => transport(tv, 'Play', { Speed: 1 })
export const televisionPause = (tv: Television) => transport(tv, 'Pause')
export const televisionStop = (tv: Television) => transport(tv, 'Stop')
export const televisionSeek = (tv: Television, to: number) => transport(tv, 'Seek', { Unit: 'REL_TIME', Target: clock(to) })

export interface TelevisionStatus {
  /** What it says it is doing: `PLAYING`, `PAUSED_PLAYBACK`, `STOPPED`, `TRANSITIONING`… */
  state: string
  failed: boolean
  position: number
  duration: number
}

export async function televisionStatus(tv: Television): Promise<TelevisionStatus> {
  const [info, at] = await Promise.all([transport(tv, 'GetTransportInfo'), transport(tv, 'GetPositionInfo').catch(() => '')])
  return {
    state: xmlText(info, 'CurrentTransportState'),
    failed: xmlText(info, 'CurrentTransportStatus') === 'ERROR_OCCURRED',
    position: readClock(xmlText(at, 'RelTime')),
    duration: readClock(xmlText(at, 'TrackDuration')),
  }
}

/** What it takes, and nothing at all from a set that won't say. */
async function takes(tv: Television) {
  return tv.formats ? readFormats(await order(tv.formats, CONNECTION, 'GetProtocolInfo').catch(() => '')) : new Set<string>()
}

/** The television described at `location`, or null for one that can't show a film. */
export async function readTelevision(location: string): Promise<CastDevice | null> {
  try {
    const answer = await request(location)
    const device = answer.status === 200 ? readDescription(answer.body, location) : null
    if (!device)
      return null
    // Every network speaker answers the same question with the same yes. One that
    // lists what it plays and has no picture among it isn't a screen.
    const formats = [...await takes(device.tv!)]
    return !formats.length || formats.some(format => /^(?:video\/|\*)/.test(format)) ? device : null
  }
  catch {
    return null
  }
}

/** Look for televisions, reporting each as it is found: a quick round, then a patient one for the sets that take their time. */
export async function findTelevisions(onFound: (device: CastDevice) => void, signal?: AbortSignal) {
  const seen = new Set<string>()
  for (const wait of [1200, 3500]) {
    if (signal?.aborted)
      return
    const locations = await invoke<string[]>('dlna_search', { wait }).catch(() => [])
    await Promise.all(locations.filter(location => !seen.has(location)).map(async location => {
      seen.add(location)
      const device = await readTelevision(location)
      if (device && !signal?.aborted)
        onFound(device)
    }))
  }
}

// --- Handing it a film --------------------------------------------------------

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Has it come for the film yet? */
const asked = () => invoke<boolean>('dlna_asked').catch(() => true)

/** How many looks a set gets to start showing something, and how many to come for the film at all. */
const LOOKS = 28
const KNOCKS = 17

/** What `src` is to the mirror's television door, as `Film` in dlna.rs takes it — and what to call it. */
async function source(src: string) {
  const parts = streamParts(src)
  if (parts) {
    const file = (await torrentDetails(parts.id))?.files?.[parts.index]
    return { name: file?.components?.at(-1) ?? file?.name ?? '', size: file?.length, torrent: [parts.id, parts.index] }
  }
  // A path is `cast_share`'s to know, and it has been told.
  return /^https?:/i.test(src) ? { name: new URL(src).pathname, link: src } : { name: src }
}

/**
 * Is it still where it was? Plenty of sets take a new port every time they are
 * switched on, so one remembered from last week is looked for again by the name
 * that doesn't change, and `device` put right where it is found.
 */
async function locate(device: CastDevice) {
  const there = await transport(device.tv!, 'GetTransportInfo').then(() => true, e => e instanceof Refused)
  if (there)
    return true
  const looking = new AbortController()
  let found = false
  await findTelevisions(now => {
    if (now.tv!.udn !== device.tv!.udn)
      return
    Object.assign(device, now)
    found = true
    looking.abort()
  }, looking.signal)
  return found
}

/**
 * Send it to where this device had got to, and see that it went.
 *
 * "Playing" is what plenty of sets say the moment they are told to, before the
 * file is open — and a seek sent then is refused by some and by others taken with
 * a yes and forgotten, which is a film from the top. So it is asked for once
 * there is a film to seek in, which is when its length is known, and again if the
 * picture isn't there. One that reports no position at all is left at three.
 */
async function resumeAt(tv: Television, to: number, every: number) {
  let asked = 0
  for (let look = 0; look < 12 && asked < 3; look++) {
    const now = await televisionStatus(tv).catch(() => null)
    if (now && asked && Math.abs(now.position - to) < 20)
      return
    if (now?.duration || now?.position || look > 4)
      await televisionSeek(tv, to).then(() => asked++, () => {})
    await pause(every * 2)
  }
}

/**
 * Put a film on a television. Null once it says it is playing.
 *
 * `every` is only how often it is asked, and a parameter so a check doesn't have
 * to wait for real.
 */
export async function castToTelevision(device: CastDevice, src: string, play: Omit<CastPlay, 'url'>, every = 700): Promise<CastProblem | null> {
  if (!await locate(device))
    return { message: $t('Couldn\'t reach that device.') }
  const tv = device.tv!
  // Nobody has this code, which is the point: with an empty one the mirror would
  // take a "play me the next episode" from anything on the network (see `reply`
  // in cast.rs), and a television never sends one.
  const secret = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16)).join('')
  const base = await shareEngine(true, src, secret)
  if (!base)
    return { message: $t('This device couldn\'t start serving the film to the network.') }

  const { name, size, ...where } = await source(src)
  const ext = extension(name)
  const mime = mimeFor(ext, await takes(tv))
  const subtitle = subRip(play.subtitle)
  const key = Date.now().toString(36)
  await invoke('dlna_film', { film: { key, mime, subtitle: subtitle || null, ...where } })

  const url = `${base}/upnp/tv/${key}/film.${ext}`
  try {
    // Some refuse a second film while the first is on.
    await televisionStop(tv).catch(() => {})
    await transport(tv, 'SetAVTransportURI', {
      CurrentURI: url,
      CurrentURIMetaData: describeFilm({
        url,
        mime,
        size,
        title: play.title || 'Ventic',
        duration: play.duration,
        subtitle: subtitle ? `${base}/upnp/tv/${key}/film.srt` : '',
      }),
    })
    await televisionPlay(tv)

    let status: TelevisionStatus | null = null
    let here = false
    for (let look = 0; look < LOOKS && !(here && status?.state === 'PLAYING') && !status?.failed; look++) {
      if (!here && look === KNOCKS)
        break
      await pause(every)
      status = await televisionStatus(tv).catch(() => null)
      // "Playing" is not an answer by itself: some say it the moment they are
      // told to, and go on saying it in front of a firewall.
      here = await asked()
    }
    // Still working on it is not a failure: a film the engine has only just
    // started on takes as long here as it does in the player.
    if (!here || status?.failed || !/^(?:PLAYING|TRANSITIONING)$/.test(status?.state ?? ''))
      return await refusal(device)

    if (play.position >= 1)
      await resumeAt(tv, play.position, every)
    return null
  }
  catch (e) {
    return e instanceof Refused ? refusal(device) : { message: $t('Couldn\'t reach that device.') }
  }
}

/** Why it isn't playing: it never came for the film, which is this machine's firewall, or it did and can't read it. */
async function refusal(device: CastDevice): Promise<CastProblem> {
  // Or it plays after all, a minute later, a film this screen said had failed.
  await televisionStop(device.tv!).catch(() => {})
  return !await asked()
    ? { message: $t('{device} couldn\'t reach this device. A firewall here is blocking port {port}.', { device: device.name, port: MIRROR_PORT }), command: await firewallHint() }
    : { message: $t('{device} can\'t play this file. A 1080p x264 release is the likeliest to work.', { device: device.name }) }
}
