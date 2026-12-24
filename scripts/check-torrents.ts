import assert from 'node:assert'
import process from 'node:process'
import { addTorrent, bufferWindow, diskBudget, ENGINE, engineReason, filedAs, findReleases, haveAt, heldAround, httpUrl, isAwkward, isBloated, limitToFiles, MIN_LIBRARY, normalizeSource, parseRelease, pickBest, pickSubtitleFiles, pickVideoFile, planEviction, planNetwork, planRelease, releaseKey, setDownloadDir, setQuality, setSources, setStreamDir, shouldStream, STALLED, startTorrent, streamParts, toRelease, uploadLimit, usedBytes } from '../app/utils/torrents'
// Self-check for the torrent parser/ranker: `bun scripts/check-torrents.ts`.
// The fixture is the response shape a source answers with, filled in with a
// public-domain film. `--live <source-url> <imdb-id>` also searches for real.
import './i18n-stub'

const streams = [
  {
    name: 'Example\n4k HDR',
    title: 'Sintel 2010 Bluray 2160p AV1 HDR10\n👤 96 💾 8.91 GB ⚙️ indexer-a',
    infoHash: 'aaa',
    fileIdx: 0,
  },
  {
    name: 'Example\n1080p',
    title: 'Sintel.2010.1080p.BluRay.x264\n👤 40 💾 2.1 GB ⚙️ indexer-b',
    infoHash: 'bbb',
    fileIdx: 3,
    sources: ['tracker:udp://private.example:6969/announce', 'dht:bbb'],
  },
  {
    name: 'Example\n1080p',
    title: 'Sintel.2010.1080p.WEB-DL\n👤 900 💾 66.25 GB ⚙️ indexer-a', // remux: too big to stream
    infoHash: 'ccc',
  },
  {
    name: 'Example\n1080p',
    title: 'Sintel.2010.1080p.HDCAM\n👤 5000 💾 1.5 GB ⚙️ indexer-c', // junk, whatever the seeders
    infoHash: 'ddd',
  },
  {
    name: 'Example\n720p',
    title: 'Sintel 2010 720p BRrip\n👤 170 💾 464.62 MB ⚙️ indexer-b',
    infoHash: 'eee',
  },
  {
    name: 'Example\n1080p',
    // Same tier as bbb, far more seeders, but 12 GB buys nothing on a stream.
    title: 'Sintel.2010.1080p.BluRay.REMUX\n👤 4000 💾 12 GB ⚙️ indexer-a',
    infoHash: 'fff',
  },
]

const parsed = streams.flatMap(s => toRelease(s) ?? [])
assert.equal(parsed.length, 5, 'the HDCAM release is dropped')

const [uhd, hd] = parsed
assert.equal(uhd!.seeders, 96)
assert.equal(uhd!.size, '8.91 GB')
assert.equal(uhd!.source, 'indexer-a')
assert.equal(uhd!.quality, '4k HDR')
assert.equal(hd!.bytes, 2.1 * 1024 ** 3)

// How the numbers are written, which no two panels agree on. Each of these was
// read wrongly once: "1,234" as a single seeder (so the best-seeded release in
// the list was demoted under `THIN`), "2,5 GB" as five gigabytes, and a scene 4k
// labelled only UHD as no tier at all — last behind every 480p.
const written = (title: string) => toRelease({ infoHash: 'zzz', name: 'Example', title })!
assert.equal(written('Film.2021.1080p.WEB\n👤 1,234 💾 2.1 GB').seeders, 1234, 'thousands-grouped seeders')
assert.equal(written('Film.2021.1080p.WEB\n👤 1.234 💾 2.1 GB').seeders, 1234, 'grouped with full stops')
assert.equal(written('Film.2021.1080p.WEB\n👤 40 💾 2,5 GB').bytes, 2.5 * 1024 ** 3, 'a comma is a decimal point')
assert.equal(written('Film.2021.1080p.WEB\n👤 40 💾 2.5GB').bytes, 2.5 * 1024 ** 3, 'no space before the unit')
assert.equal(written('Film.2021.UHD.BluRay.REMUX\n👤 4 💾 60 GB').quality, '4k', 'UHD is a 4k')
assert.equal(written('Film.2021.2160p.WEB\n👤 4 💾 20 GB').quality, '4k', 'and so is 2160p')
assert.equal(hd!.fileIdx, 3)
assert.ok(hd!.magnet.startsWith('magnet:?xt=urn:btih:bbb&dn=Sintel.2010.1080p.BluRay.x264&tr='))
assert.ok(hd!.magnet.includes(encodeURIComponent('udp://private.example:6969/announce')), 'keeps the release\'s own tracker')
assert.ok(hd!.magnet.includes(encodeURIComponent('udp://tracker.opentrackr.org:1337/announce')), 'adds the public ones')

// 1080p beats 4k and 720p; the 66 GB remux with 900 seeders is still skipped,
// and the 12 GB one loses to the 2.1 GB copy of the same tier despite 100x the
// seeders — bitrate that size buys can't be streamed anyway.
assert.equal(pickBest(parsed)!.hash, 'bbb')
assert.equal(pickBest([]), null)
// Nothing streamable (all junk/oversized) must report nothing, not a bad pick.
assert.equal(pickBest(parsed.filter(t => t.hash === 'ccc')), null)
// With no sane-sized 1080p left, the fat one still beats dropping a tier.
assert.equal(pickBest(parsed.filter(t => ['fff', 'eee'].includes(t.hash)))!.hash, 'fff')

// --- Links a source resolved itself -------------------------------------------
// The same protocol carries plain HTTP streams: a debrid addon has already
// fetched the torrent on its own servers and answers with a link to the file.
// There is no swarm behind one and nothing lands on this device, so neither the
// seeder count nor the storage budget has anything to say about it.

const linkStreams = [
  {
    name: 'Example\n1080p',
    // `description` is what `title` was renamed to; addons emit one or the other.
    description: 'Sintel.2010.1080p.WEB-DL\n👤 0 💾 2.2 GB ⚙️ debrid',
    url: 'https://debrid.example/dl/abc/Sintel.mkv',
  },
  {
    name: 'Example\n1080p',
    title: 'Sintel.2010.1080p.BluRay.x264\n👤 40 💾 2.1 GB ⚙️ indexer-b',
    infoHash: 'bbb',
  },
  // An addon serving its own files draws no stats line, and says the size here.
  {
    name: 'Example\n720p',
    title: 'Sintel.2010.720p.WEB',
    url: 'https://host.example/sintel-720.mp4',
    behaviorHints: { videoSize: 900_000_000 },
  },
  // Neither a torrent nor a link this app can open: a handoff to another player.
  { name: 'Example', title: 'Sintel', url: 'magnet:?xt=urn:btih:zzz' },
  { name: 'Example', title: 'Sintel' },
]
const links = linkStreams.flatMap(s => toRelease(s) ?? [])
assert.equal(links.length, 3, 'a stream with neither an info hash nor an http link is dropped')

const [debrid, sameTier, hosted] = links
assert.equal(debrid!.url, 'https://debrid.example/dl/abc/Sintel.mkv')
assert.equal(debrid!.hash, '', 'a link has no info hash')
assert.equal(debrid!.magnet, '', 'and nothing to hand the engine')
assert.equal(debrid!.bytes, 2.2 * 1024 ** 3, 'the stats line parses out of `description` too')
assert.equal(hosted!.bytes, 900_000_000, 'and out of behaviorHints where there is no stats line')
assert.equal(hosted!.size, '858.3 MB')
// Identity is the hash for a torrent and the link itself for a link — dedupe,
// list keys and the "already added" mark all hang on it.
assert.equal(releaseKey(debrid!), debrid!.url)
assert.equal(releaseKey(sameTier!), 'bbb')

// Same tier, same size class: the copy that needs no swarm wins. Its zero
// seeders would have dropped it outright before — that filter is about torrents.
assert.equal(pickBest(links)!.url, debrid!.url)
// …but a link is never worth a whole quality tier, same as everything else.
assert.equal(pickBest([sameTier!, hosted!])!.hash, 'bbb', 'a 1080p torrent beats a 720p link')
// A device with no room left can still play one: nothing is written to it.
assert.equal(pickBest(links, 100)!.url, debrid!.url, 'the storage budget is not its business')
assert.equal(pickBest([sameTier!], 100), null, 'which a torrent does not get away with')

// An addon that scrapes hosters sizes nothing and labels little ("🅵🅷🅳" is not
// a resolution anybody parses), so its real streams say neither how big nor how
// sharp — exactly what an error says. What tells them apart is that they name a
// file or a playlist, if only inside the proxy's encoded target.
const hosters = [
  { name: '🤌 Example 🍿', title: '🎬 Sintel\n🗣 🇬🇧\n🎦 🅵🅷🅳\n🌐 Proxy (ON)', url: 'http://192.168.1.9:8888/extractor/video.m3u8?host=x&d=https%3A%2F%2Fhost.example%2Fmovie%2F1%2F' },
  { name: '🤌 Example 🌍', title: '🎬 Sintel ▪ S1E1\n🗣 [SUB]\n🌐 Proxy (ON)', url: 'http://192.168.1.9:8888/proxy/stream?d=https%3A%2F%2Fcdn.example%2FSintel_Ep_01.mp4&api_password=p' },
  { name: '🤌 Example 🪐', title: '🎬 Sintel ▪ S1E1\n🗣 [SUB]\n🌐 Proxy (OFF)', url: 'https://cdn.example/DDL/Sintel_Ep_01.mp4?token=t' },
]
assert.deepEqual(hosters.map(s => toRelease(s)?.name), ['Sintel', 'Sintel ▪ S1E1', 'Sintel ▪ S1E1'], 'a link that names its file is a release')
assert.equal(toRelease({ name: 'Example', title: 'Not released yet', url: 'https://addon.example/notice' }), null, 'and one that names nothing still is not')

// --- Every addon draws its own title -----------------------------------------
// The protocol fixes the fields, not the text, so each field is read by its look
// and not its line. Shapes copied from each addon's live output (film swapped
// for Sintel) — a new addon's shape belongs here, not in a branch.
const addons = [
  // The name behind an icon, the resolution in a one-line label.
  {
    name: '[TORRENT🧲] Example 1080p',
    description: '📄 Sintel.2010.1080p.BluRay.x264-GRP.mkv\n📹 avc | 🔊 AAC\n👤 40 💾 2.1 GB 🔎 indexer-a\n🇬🇧',
    infoHash: 'icons',
    behaviorHints: { filename: 'Sintel.2010.1080p.BluRay.x264-GRP.mkv', videoSize: 2254857830 },
  },
  // The same addon's plain style, for clients that draw no emoji.
  { name: '[TORRENT] Example 720p', description: 'Sintel.2010.720p.WEB.x264\nSeeders: 12 Size: 900.0 MB Source: indexer-b', infoHash: 'plain' },
  // Off a debrid hash list, which counts no swarm at all.
  { name: '[TORRENT🧲] Example 2160p', description: '📄 Sintel.2010.2160p.UHD.BluRay.x265-GRP.mkv\n📹 hevc • HDR • 10bit\n💾 14.2 GB 🔎 hashlist', infoHash: 'uncounted' },
  // No release name in the text at all, and 🌐 is the languages.
  {
    name: 'Example 🧲 P2P ⏳ 4k',
    description: '🎨 HDR10 📺 WEB-DL 🎞️ HEVC 🎵 DDP\n📦 9.8 GB / 40.1 GB 👤 25\n🌐 English + French\n🔗 indexer-c | 🧑‍💻 someone',
    infoHash: 'hints',
    behaviorHints: { filename: 'Sintel.2010.2160p.WEB-DL.DDP5.1.HEVC-GRP.mkv' },
  },
  // GiB, "👥 N seeders", the release group behind ⚙️, and behind 🔗 every
  // scraper that found it — which is the origin, and not the group.
  {
    name: '[P2P☁️] Example\n1080p',
    description: '📄 Sintel.2010.1080p.WEB-DL.x264.mkv\n📺 1080p | web | h264\n💾 1.51 GiB   👥 100 seeders   ⚙️ GRP\n🔗 scraper-a,scraper-b',
    infoHash: 'gib',
    behaviorHints: { filename: 'Sintel.2010.1080p.WEB-DL.x264.mkv', videoSize: 1625672967 },
  },
  // No resolution in the label, and the origin behind 🌐.
  { name: 'Example', title: 'Sintel 2010 720p BluRay x264\n💾 850 MB 👥 S:33 🌐 indexer-e 🎞 x264', infoHash: 'globe' },
  // Not releases: an addon's error, and a tip jar.
  { name: '[❌] Example', description: 'Unable to get metadata.', url: 'https://addon.example' },
  { name: 'Example', title: '🤝 Support this addon\n☕ Buy me a coffee', externalUrl: 'https://tips.example' },
]
const read = addons.flatMap(s => toRelease(s) ?? [])
assert.deepEqual(
  read.map(r => [r.hash, r.name, r.quality, r.seeders, r.size, r.source]),
  [
    ['icons', 'Sintel.2010.1080p.BluRay.x264-GRP.mkv', '1080p', 40, '2.1 GB', 'indexer-a'],
    ['plain', 'Sintel.2010.720p.WEB.x264', '720p', 12, '900.0 MB', 'indexer-b'],
    ['uncounted', 'Sintel.2010.2160p.UHD.BluRay.x265-GRP.mkv', '4k', null, '14.2 GB', 'hashlist'],
    ['hints', 'Sintel.2010.2160p.WEB-DL.DDP5.1.HEVC-GRP.mkv', '4k', 25, '9.8 GB', 'indexer-c'],
    ['gib', 'Sintel.2010.1080p.WEB-DL.x264.mkv', '1080p', 100, '1.51 GiB', 'scraper-a'],
    ['globe', 'Sintel 2010 720p BluRay x264', '720p', 33, '850 MB', 'indexer-e'],
  ],
  'every addon read alike, and an error or a tip jar is not a release',
)
const byHash = Object.fromEntries(read.map(r => [r.hash, r]))
assert.equal(byHash.gib!.bytes, 1.51 * 1024 ** 3, 'GiB weighs what GB does here')
assert.equal(byHash.gib!.file, null, 'a name that is itself a file is not a pack\'s episode')
assert.equal(
  toRelease({ name: 'Example 1080p', description: '📺 WEB-DL\n📦 2.1 GB 👤 9\n🔗 indexer-a', infoHash: 'x', behaviorHints: { filename: 'Sintel.2010.1080p.WEB-DL.mkv' } })!.name,
  'Sintel.2010.1080p.WEB-DL.mkv',
  'one field behind an icon is not a release name',
)
assert.ok(toRelease({ name: 'X\n1080p', title: 'Sintel.2010.1080p.HDTV.ts\n👤 5', infoHash: 't' }), 'a .ts file is a container, not a telesync')
assert.equal(toRelease({ name: 'X\n1080p', title: 'Sintel 2010 1080p WEB-DL Subs GRP&nbsp;\n👤 5', infoHash: 'n' })!.name, 'Sintel 2010 1080p WEB-DL Subs GRP', 'an indexer\'s HTML entity is decoded, not shown')
assert.equal(toRelease({ name: 'X\n1080p', title: 'Seed 2007 1080p BluRay\n💾 2 GB', infoHash: 's' })!.seeders, null, 'a film called Seed has no seeders to read')

// An uncounted swarm is not a dead one — dropping those emptied a whole source's
// search — but it never outranks a swarm that is counted.
assert.equal(pickBest([byHash.uncounted!])!.hash, 'uncounted', 'a count nobody gave is not zero')
assert.equal(pickBest([byHash.uncounted!, byHash.hints!])!.hash, 'hints', 'a swarm it can see beats one it cannot')
assert.equal(pickBest([{ ...byHash.icons!, seeders: 0 }]), null, 'a zero the source said is still dead')
assert.equal(pickBest(read)!.hash, 'gib', 'and one pick runs across all of them at once')

// --- A drive that caps one file ----------------------------------------------
// A TV formats a USB stick as FAT32, which stops at 4 GiB however much of the
// drive is free. The store hands that down as `maxBytes` (see the downloads
// store), so it is the same ceiling the disk budget uses — a release over it is
// dropped rather than downloaded to the 4 GiB mark and abandoned there.
const FAT32 = 4 * 1024 ** 3 - 1
// The 8.91 GB 4k copy is out, the 2.1 GB 1080p one is not.
assert.equal(pickBest(parsed, FAT32)!.hash, 'bbb', 'the cap drops what will not fit')
assert.equal(
  pickBest(parsed.filter(t => t.hash === 'aaa'), FAT32),
  null,
  'and leaves nothing rather than a release that dies at 4 GiB',
)
// Still not a link's problem: it never touches the drive that has the limit.
assert.equal(pickBest(links, FAT32)!.url, debrid!.url, 'a direct link is exempt from it')

// A player that is the system webview (Android, macOS) has the device's codecs
// and no others, so between two equal releases it takes the one it can decode —
// but not at the cost of a whole quality tier.
const codecs = [
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.WEB-DL.x265.10bit.DDP5.1\n👤 900 💾 2.8 GB ⚙️ a', infoHash: 'h265' },
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.WEB-DL.x264.AAC\n👤 120 💾 2.4 GB ⚙️ b', infoHash: 'h264' },
  { name: 'Example\n720p', title: 'Sintel.2010.720p.WEB.x264\n👤 40 💾 1.1 GB ⚙️ b', infoHash: 'sd' },
].flatMap(s => toRelease(s) ?? [])

assert.equal(pickBest(codecs)!.hash, 'h265', 'mpv plays anything, so seeders decide')
assert.equal(pickBest(codecs, undefined, true)!.hash, 'h264', 'a webview takes the one it can decode')
assert.equal(
  pickBest(codecs.filter(t => t.hash !== 'h264'), undefined, true)!.hash,
  'h265',
  'still not worth dropping to 720p over',
)
assert.ok(isAwkward(codecs[0]!) && !isAwkward(codecs[1]!))

// --- A label is not a bitrate ------------------------------------------------
// Every copy in a search is the same film, so the tier's own median is what
// "1080p" weighs for this one. The 700 MB entry is 1080p by frame size and by
// nothing else, and no number of seeders makes it the pick.
const sameFilm = [
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.WEB.x264\n👤 900 💾 700 MB ⚙️ a', infoHash: 'mush' },
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.BluRay.x264\n👤 40 💾 2.2 GB ⚙️ b', infoHash: 'good' },
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.WEB-DL.x264\n👤 30 💾 2.4 GB ⚙️ c', infoHash: 'also' },
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.BluRay.x265\n👤 20 💾 2.6 GB ⚙️ d', infoHash: 'more' },
].flatMap(s => toRelease(s) ?? [])

assert.equal(pickBest(sameFilm)!.hash, 'good', 'a starved copy loses its tier, whatever its seeders')
// It wants one release, not an order: a sort ran every name's regexes in each
// of ~1500 comparisons, 150ms on the TV for one popular film.
assert.doesNotMatch(pickBest.toString(), /\.sort\(/, 'pickBest is one pass over the list')

// --- Subtitles nobody can turn off --------------------------------------------
// Clayface as one source listed it: the best-seeded 1080p was a WEBRip with
// Chinese burned in and nothing in its name to say so, and the next one down a
// WEB-DL with nearly as many peers. A capture is where unannounced hard subs
// come from, so between healthy swarms the service's own file wins — and one
// that says it is hard-subbed loses to everything.
const painted = [
  { name: 'Example\n1080p', title: 'Sintel 2010 1080p WEBRip\n👤 2832 💾 2 GB ⚙️ a', infoHash: 'rip' },
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.REPACK.WEB-DL.AAC5.1.H.264-GRP\n👤 2606 💾 3.67 GB ⚙️ b', infoHash: 'webdl' },
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.WEB-DL.x264-GRP\n👤 40 💾 2.4 GB ⚙️ c', infoHash: 'lonely' },
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.HC.WEB-DL.x264\n👤 9000 💾 2.2 GB ⚙️ d', infoHash: 'hc' },
  { name: 'Example\n720p', title: 'Sintel.2010.720p.BluRay.x264\n👤 300 💾 1.1 GB ⚙️ e', infoHash: 'sd' },
].flatMap(s => toRelease(s) ?? [])
const paint = (...hashes: string[]) => pickBest(painted.filter(t => hashes.includes(t.hash)))?.hash
assert.equal(paint('rip', 'webdl', 'lonely', 'hc', 'sd'), 'webdl', 'a WEB-DL with nearly the peers beats a WEBRip')
assert.equal(paint('rip', 'lonely'), 'rip', 'but not one with a fiftieth of them')
assert.equal(pickBest(painted.filter(t => ['rip', 'webdl'].includes(t.hash)), undefined, false, 3 * 1024 ** 3)!.hash, 'webdl', 'even where only the WEBRip fits on the disk, as on the TV')
assert.equal(
  pickBest([...painted.filter(t => t.hash === 'rip'), { ...painted.find(t => t.hash === 'webdl')!, bytes: 9 * 1024 ** 3 }, ...painted.filter(t => t.hash === 'lonely')])!.hash,
  'rip',
  'and a bloated WEB-DL is no reason to drop to one with forty peers',
)
assert.equal(paint('hc', 'sd'), 'sd', 'painted-on subtitles lose to a clean 720p')
assert.equal(paint('hc'), 'hc', 'and still play when there is nothing else')
const chinese = toRelease({ name: 'X\n1080p', title: '泥面人.内嵌中字.Sintel.2010.1080p.WEB-DL\n👤 900 💾 2 GB', infoHash: 'cjk' })!
assert.equal(pickBest([chinese, ...painted.filter(t => t.hash === 'sd')])!.hash, 'sd', 'and so do the ones that say it in Chinese')
assert.equal(
  pickBest(sameFilm.slice(0, 2))!.hash,
  'mush',
  'two copies are each other\'s outlier — with no sample there is no verdict',
)

// --- The tier you asked for, when it is really there --------------------------
const swarms = [
  { name: 'Example\n4k HDR', title: 'Sintel.2010.2160p.WEB-DL\n👤 2 💾 15 GB ⚙️ a', infoHash: 'uhd' },
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.WEB-DL\n👤 200 💾 2.4 GB ⚙️ b', infoHash: 'hd' },
].flatMap(s => toRelease(s) ?? [])

setQuality('2160p')
assert.equal(pickBest(swarms)!.hash, 'hd', 'a 4k two people are seeding loses to a healthy 1080p')
assert.equal(
  pickBest(swarms.filter(t => t.hash === 'uhd'))!.hash,
  'uhd',
  'and is still played when it is the only thing there',
)
assert.equal(pickBest(parsed)!.hash, 'aaa', 'a live 4k is taken when one was asked for')
// "4k" and "2160p" are one tier under two labels, so the fat cap is the 4k one.
assert.ok(!isBloated(swarms[0]!), '15 GB is not a bloated 2160p')
setQuality('')
assert.equal(pickBest(parsed)!.hash, 'bbb', 'and the streaming default comes back')

// ...but the name is only half of it. With a device to ask — Android, where the
// player is ExoPlayer on the platform's own decoders — the answer comes from
// what it actually has, and a TV box with Dolby and HEVC keeps the release a
// phone would have been steered off. Left installed on purpose: nothing below
// asks about codecs, and `deviceCodecs` caches for the life of the process.
;(globalThis as any).VenticPlayer = { codecs: () => JSON.stringify(['audio/eac3', 'video/hevc']) }
assert.ok(!isAwkward(codecs[0]!), 'a decoder it has is not a codec to avoid')
assert.equal(pickBest(codecs, undefined, true)!.hash, 'h265', 'so it stops taking the x264 copy')

const files = [
  { name: 'readme.txt', length: 30, included: true },
  { name: 'Sample/sample.mkv', length: 40_000_000, included: true },
  { name: 'Sintel.2010.1080p.mkv', length: 2_100_000_000, included: true },
]
assert.equal(pickVideoFile(files, null), 2, 'largest video wins when there is no hint')
assert.equal(pickVideoFile(files, 1), 1, 'a hint pointing at a video is trusted')
assert.equal(pickVideoFile(files, 0), 2, 'a hint pointing at a .txt is not')
assert.equal(pickVideoFile([{ name: 'readme.txt', length: 1, included: true }], null), null)

// A season pack: the episode you asked for, not the biggest file in the pack.
const pack = [
  { name: 'Example.Show.S01E01.1080p.mkv', length: 3_000_000_000, included: true },
  { name: 'Example.Show.S01E02.1080p.mkv', length: 2_000_000_000, included: true },
  { name: 'Example.Show.S01E10.1080p.mkv', length: 2_500_000_000, included: true },
]
assert.equal(pickVideoFile(pack, null, { season: 1, episode: 2 }), 1, 'matches S01E02 by name')
assert.equal(pickVideoFile(pack, 0, { season: 1, episode: 2 }), 1, 'the name beats a stale hint')
assert.equal(pickVideoFile(pack, null, { season: 1, episode: 1 }), 0, 'E01 is not E10')
assert.equal(pickVideoFile(pack, null, { season: 2, episode: 2 }), 0, 'no match falls back to largest')
assert.equal(pickVideoFile([{ name: 'Show 1x02 HDTV.avi', length: 5, included: true }], null, { season: 1, episode: 2 }), 0)

// A fansub pack writes the number and nothing else, and its episodes all weigh
// the same — so falling through to "the biggest" played an arbitrary episode of
// the right show. Taken only when exactly one file carries the number, because
// resolutions, years and codecs are numbers too.
const fansub = [
  { name: '[Group] Show - 01 [1080p][x265].mkv', length: 1_000_000_000, included: true },
  { name: '[Group] Show - 02 [1080p][x265].mkv', length: 1_000_000_001, included: true },
]
assert.equal(pickVideoFile(fansub, null, { season: 1, episode: 1 }), 0, 'absolute numbering, episode 1')
assert.equal(pickVideoFile(fansub, null, { season: 1, episode: 2 }), 1, 'absolute numbering, episode 2')
assert.equal(pickVideoFile([
  { name: 'Show - Episode 1.mkv', length: 5, included: true },
  { name: 'Show - Episode 2.mkv', length: 5, included: true },
], null, { season: 1, episode: 2 }), 1, 'spelled out')
// Ambiguous says nothing: both files carry a bare 2, so neither is the episode.
assert.equal(pickVideoFile([
  { name: 'Show - 05 [2.0ch].mkv', length: 9, included: true },
  { name: 'Show - 06 [2.0ch].mkv', length: 8, included: true },
], null, { season: 1, episode: 2 }), 0, 'a number two files share is not an episode number')
// And a hint still beats it — the source resolved the file itself.
assert.equal(pickVideoFile(fansub, 0, { season: 1, episode: 2 }), 0, 'the source\'s own index wins')
// Once the engine has been narrowed to one file, that's the one to play back.
assert.equal(pickVideoFile(pack.map((f, i) => ({ ...f, included: i === 2 })), null), 2)

// --- What the downloads page plays something *as* -----------------------------
// `ventic.cached` read backwards. Get this wrong and playing from Downloads is
// a bare magnet: it plays, and nothing about it is ever remembered.

const filed = {
  'movie:4808': { hash: 'aaa', file: 0 },
  'tv:1396:1:2': { hash: 'pack', file: 1 },
}
assert.equal(filedAs(filed, 'aaa'), 'movie:4808', 'one entry for the hash is the answer')
assert.equal(filedAs(filed, 'aaa', 0), 'movie:4808')
assert.equal(filedAs(filed, 'nope'), '', 'a pasted magnet is nobody\'s title')
// Written with the hash as one endpoint spells it, read with the hash as another
// one does — the same disagreement `heldCopy` already allows for. Getting it
// wrong is silent: the film plays, and nothing about it is ever recorded.
assert.equal(filedAs({ 'movie:4808': { hash: 'AAA', file: 0 } }, 'aaa'), 'movie:4808', 'the case of a hash decides nothing')
assert.equal(filedAs(filed, 'pack', 1), 'tv:1396:1:2', 'the file it was filed under')
// The rest of a pack was never filed — the siblings give the show, the name the
// episode. Neither half is trusted on its own.
assert.equal(filedAs(filed, 'pack', 2, pack[2]), 'tv:1396:1:10', 'S01E10 off the file name')
assert.equal(filedAs(filed, 'pack', 2), '', 'no file, no episode, no guess')
assert.equal(filedAs(filed, 'aaa', 1, pack[2]), '', 'a movie hash never becomes an episode')
assert.equal(filedAs({ ...filed, 'tv:1396:1:1': { hash: 'pack', file: 0 } }, 'pack'), '', 'two episodes of one pack and no file: nothing says which would play')
assert.equal(filedAs(filed, 'pack', 0, { name: 'video.mkv', length: 1, included: true, components: ['Example.Show.S01E01.1080p', 'video.mkv'] }), 'tv:1396:1:1', 'the episode can be in the folder rather than the file name')

// --- Subtitles shipped inside the torrent -------------------------------------

// One video: every subtitle in the torrent can only belong to it, wherever the
// release chose to file them.
const withSubs = [
  { name: 'Sintel.2010.1080p.mkv', length: 2_100_000_000, included: true },
  { name: 'Sintel.2010.1080p.eng.srt', length: 60_000, included: true },
  { name: '2_Slovenian.srt', length: 55_000, included: true, components: ['Subs', '2_Slovenian.srt'] },
  { name: 'readme.txt', length: 30, included: true },
]
assert.deepEqual(pickSubtitleFiles(withSubs, 0), [1, 2])
assert.deepEqual(pickSubtitleFiles(files, 2), [], 'a release with none costs nothing')

// A season pack: only the episode being watched, however the subtitles are laid
// out — beside the video, or in a folder that names the episode itself.
const packSubs = [
  { name: 'Example.Show.S01E01.1080p.mkv', length: 3_000_000_000, included: true },
  { name: 'Example.Show.S01E02.1080p.mkv', length: 2_000_000_000, included: true },
  { name: 'Example.Show.S01E01.1080p.eng.srt', length: 50_000, included: true },
  { name: 'Example.Show.S01E02.1080p.eng.srt', length: 50_000, included: true },
  { name: '2_English.srt', length: 50_000, included: true, components: ['Subs', 'Example.Show.S01E02', '2_English.srt'] },
  { name: '2_English.srt', length: 50_000, included: true, components: ['Subs', 'Example.Show.S01E10', '2_English.srt'] },
]
assert.deepEqual(pickSubtitleFiles(packSubs, 1), [3, 4], 'E02 only, sibling and Subs/ alike')
assert.deepEqual(pickSubtitleFiles(packSubs, 0), [2], 'E01 is not E10 either')
// 1x02 spells the same episode, and a pack that numbers nothing falls back to
// the video's own name rather than pulling every language of every episode.
assert.deepEqual(pickSubtitleFiles([
  { name: 'Show 1x02 HDTV.avi', length: 5, included: true },
  { name: 'Show 1x01 HDTV.avi', length: 5, included: true },
  { name: 'Show 1x02 HDTV.srt', length: 5, included: true },
], 0), [2])
assert.deepEqual(pickSubtitleFiles([
  { name: 'Feature.CD1.avi', length: 5, included: true },
  { name: 'Feature.CD2.avi', length: 5, included: true },
  { name: 'Feature.CD2.srt', length: 5, included: true },
], 1), [2])

// --- Reading a release name ---------------------------------------------------
// A magnet arrives with nothing but its release name, and no catalogue has ever
// heard of "House.of.the.Dragon.S01.1080p.BluRay.x265[eztv.re]". Everything
// before the first technical detail is the title.
const rel = (s: string) => parseRelease(s)
assert.deepEqual(rel('House.of.the.Dragon.S01.1080p.BluRay.x265[eztv.re]'), {
  title: 'House of the Dragon',
  year: '',
  season: 1,
  episode: 0,
})
assert.deepEqual(rel('Obsession.2026.1080p.AMZN.WEB-DL.DDP5.1.H264.MP4-BEN.THE.MEN'), {
  title: 'Obsession',
  year: '2026',
  season: 0,
  episode: 0,
})
// A season pack names the season; only the file inside it names the episode.
assert.equal(rel('House.of.the.Dragon.S01E03.1080p.BluRay.x265.mkv').episode, 3)
assert.equal(rel('Show.Name.1x05.HDTV.XviD').episode, 5, 'the other way of spelling it')

// A year later than next year is part of the title, not a release year.
assert.deepEqual(rel('Blade.Runner.2049.2017.2160p.UHD.BluRay.x265'), {
  title: 'Blade Runner 2049',
  year: '2017',
  season: 0,
  episode: 0,
})
assert.equal(rel('Blade Runner 2049 1080p BluRay').title, 'Blade Runner 2049', 'even with no year to find')
// A fansub pack's episode number is not part of the show's name. This feeds the
// subtitle lookup, and "Show Name - 02" matched no catalogue entry at all — so
// an anime played from a magnet found no subtitles. A number with no dash in
// front of it is left alone, or every sequel loses its number.
assert.equal(rel('[Group] Show Name - 02 [1080p][HEVC].mkv').title, 'Show Name', 'the episode is not the title')
assert.equal(rel('[Group] Another Show - 113 [720p].mkv').title, 'Another Show', 'however far into the run it is')
assert.equal(rel('Blade Runner 2049 2017 2160p').title, 'Blade Runner 2049', 'a number with no dash stays')
assert.equal(rel('Ocean s Eleven 2001 1080p').title, 'Ocean s Eleven', 'and so does a spelled-out one')
// And a detail with nothing in front of it is the title, or these match anything.
assert.deepEqual(rel('1917.2019.1080p.BluRay.x264-SPARKS'), {
  title: '1917',
  year: '2019',
  season: 0,
  episode: 0,
})
assert.equal(rel('2012.2009.1080p.BluRay').title, '2012')

assert.equal(rel('[eztv] Some.Show.S02E10.720p.HDTV').title, 'Some Show', 'the tracker tag comes off')
assert.equal(rel('Obsession (2026) 1080p WEB-DL').year, '2026', 'a year in brackets is still a year')
assert.equal(rel('Obsession (2026) 1080p WEB-DL').title, 'Obsession', 'and the bracket does not survive it')
// A title that is already a title has nothing to cut, which is what makes this
// safe to run over everything rather than only over magnets.
assert.deepEqual(rel('Dune Part Two'), { title: 'Dune Part Two', year: '', season: 0, episode: 0 })
assert.deepEqual(rel(''), { title: '', year: '', season: 0, episode: 0 })

// --- Disk budget --------------------------------------------------------------

const GB = 1024 ** 3
// A 64 GB TV with 20 GB free: reserve 10% of the device, the rest is ours.
assert.equal(diskBudget({ free: 20 * GB, total: 64 * GB }, 0), 20 * GB - 6.4 * GB)
// Space the cache already holds is space it may reuse.
assert.equal(diskBudget({ free: 10 * GB, total: 64 * GB }, 10 * GB), 20 * GB - 6.4 * GB)
// Tiny device: the floor reserve wins, and a full disk yields no budget at all.
assert.equal(diskBudget({ free: 4 * GB, total: 8 * GB }, 0), 1 * GB)
assert.equal(diskBudget({ free: 1 * GB, total: 8 * GB }, 0), 0)
// Big disk: the reserve is capped, and the user's own cap beats the disk's room.
assert.equal(diskBudget({ free: 900 * GB, total: 2000 * GB }, 0), 880 * GB)
assert.equal(diskBudget({ free: 900 * GB, total: 2000 * GB }, 0, 50 * GB), 50 * GB)
// An unreadable disk must never produce a limit — that would delete films.
assert.equal(diskBudget(null, 0), Number.POSITIVE_INFINITY)
assert.equal(pickBest(parsed, diskBudget(null, 0))!.hash, 'bbb')
// …and a budget too small for the 2.1 GB copy drops a tier rather than failing.
assert.equal(pickBest(parsed, 1 * GB)!.hash, 'eee', 'only the 464 MB 720p fits')
assert.equal(pickBest(parsed, 100), null, 'nothing fits')

const cache = [1, 2, 3].map(id => ({
  id,
  info_hash: `h${id}`,
  stats: { progress_bytes: 5 * GB },
}))
const ages = { h1: 300, h2: 100, h3: 200 } // h2 is the least recently played
assert.equal(usedBytes(cache), 15 * GB)
assert.deepEqual(planEviction(cache, 20 * GB, [], ages), [], 'under budget: keep everything')
assert.deepEqual(planEviction(cache, 12 * GB, [], ages), [2], 'one is enough')
assert.deepEqual(planEviction(cache, 4 * GB, [], ages), [2, 3, 1], 'oldest first')
assert.deepEqual(planEviction(cache, 4 * GB, [2], ages), [3, 1], 'never what is playing')
assert.deepEqual(planEviction(cache, 4 * GB, [2], {}), [1, 3], 'no history: engine order')
assert.deepEqual(planEviction(cache, Number.POSITIVE_INFINITY, [], ages), [])

// --- Streaming instead of downloading -----------------------------------------
// A film this device can't keep streams through a buffer instead: `auto` keeps
// what fits, a drive too small to be a library keeps nothing whole, and
// `stream` never keeps a film at all.

const INF = Number.POSITIVE_INFINITY
const roomy = { budget: 100 * GB, drive: 100 * GB, fileLimit: INF }
assert.ok(!shouldStream(2 * GB, 'auto', roomy), 'a film that fits is downloaded')
assert.ok(shouldStream(2 * GB, 'stream', roomy), 'unless nothing is to be kept at all')
assert.ok(shouldStream(120 * GB, 'auto', roomy), 'one that won\'t fit even with everything evicted streams')
assert.ok(shouldStream(6 * GB, 'auto', { ...roomy, fileLimit: FAT32 }), 'as does one over a FAT32 stick\'s 4 GiB')
// The TV box: 2 GB spare is a buffer, not a library, even for a film that fits.
assert.ok(shouldStream(700 * 1024 ** 2, 'auto', { budget: 1.5 * GB, drive: 1.5 * GB, fileLimit: INF }), 'under MIN_LIBRARY nothing is kept whole')
assert.equal(MIN_LIBRARY, 10 * GB)
// A cap the user set is about how much to spend, not about the drive being small.
assert.ok(!shouldStream(2 * GB, 'auto', { ...roomy, budget: 5 * GB }), 'a 5 GiB cap still downloads what fits in it')
assert.ok(shouldStream(6 * GB, 'auto', { ...roomy, budget: 5 * GB }), 'and streams what doesn\'t')
// Nothing known is nothing guessed.
assert.ok(!shouldStream(0, 'auto', roomy), 'an unknown size is taken to fit')
assert.ok(!shouldStream(60 * GB, 'auto', { budget: INF, drive: INF, fileLimit: INF }), 'an unreadable disk never streams on a guess')

// Play no longer drops a release the disk can't hold — it streams it — but a copy
// that fits wins a tie, since that one can be watched again offline.
const pair = [
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.BluRay.x264\n👤 400 💾 5.5 GB ⚙️ a', infoHash: 'big' },
  { name: 'Example\n1080p', title: 'Sintel.2010.1080p.WEB-DL.x264\n👤 90 💾 2.2 GB ⚙️ b', infoHash: 'small' },
].flatMap(s => toRelease(s) ?? [])
assert.equal(pickBest(pair)!.hash, 'big', 'seeders decide when both fit')
assert.equal(pickBest(pair, undefined, false, 4 * GB)!.hash, 'small', 'the copy that fits wins the tie')
assert.equal(pickBest(pair.slice(0, 1), undefined, false, 4 * GB)!.hash, 'big', 'and one that doesn\'t still plays, streamed')
assert.equal(
  pickBest([pair[0]!, { ...pair[1]!, hash: 'sd', quality: '720p' }], undefined, false, 4 * GB)!.hash,
  'big',
  'never at the cost of a quality tier',
)

// The buffer: the settings' minutes at the film's own bitrate, within what the
// drive can spare — ahead first, since that is what keeps the picture moving.
const MiB = 1024 ** 2
// 7200 MiB over two hours is 1 MiB a second.
const film = { length: 7200 * MiB, duration: 7200, ahead: 300, behind: 120 }
assert.deepEqual(
  bufferWindow({ ...film, free: 100 * GB }),
  { ahead: 300 * MiB, behind: 120 * MiB + 150 * MiB },
  'minutes at the bitrate, behind plus what the player reads ahead of the picture',
)
// The TV box: 2.1 GB free, of which a gigabyte is left alone.
const tight = bufferWindow({ ...film, ahead: 30 * 60, free: 2.1 * GB })
assert.ok(tight.ahead + tight.behind <= 1.1 * GB, 'never more than the drive can spare')
assert.equal(tight.ahead, Math.round(1.1 * GB * 0.75), 'and ahead takes most of it')
assert.deepEqual(bufferWindow({ ...film, free: 0 }), { ahead: 32 * MiB, behind: 0 }, 'nowhere to put it still leaves something to read into')
assert.deepEqual(
  bufferWindow({ ...film, duration: 0, free: 100 * GB }),
  bufferWindow({ ...film, free: 100 * GB }),
  'before the player knows, a feature runs two hours',
)
assert.equal(bufferWindow({ ...film, free: INF }).ahead, 300 * MiB, 'and an unreadable disk caps nothing')

// --- Only download on Wi-Fi ---------------------------------------------------
// The rule is asymmetric on purpose: it stops anything running, but only ever
// starts what it stopped itself.

assert.deepEqual(
  planNetwork([1, 2, 3], [], [], true),
  { pause: [1, 2, 3], start: [], held: [1, 2, 3] },
  'metered: everything downloading stops',
)
assert.deepEqual(
  planNetwork([1, 2, 3], [2], [], true),
  { pause: [1, 3], start: [], held: [1, 3] },
  'except the film being watched — that download was asked for',
)
// A second poll sees the pauses have taken effect and must not forget them.
assert.deepEqual(planNetwork([], [], [1, 3], true).held, [1, 3], 'held survives the next poll')
assert.deepEqual(planNetwork([2], [], [1, 3], true).held, [1, 3, 2], 'and takes on a new one')
assert.deepEqual(
  planNetwork([], [], [1, 3], false),
  { pause: [], start: [1, 3], held: [] },
  'back on Wi-Fi: exactly what was held starts again',
)
// The one that matters: a torrent the user paused by hand was never held, so
// reaching Wi-Fi must not start it behind their back.
assert.deepEqual(planNetwork([], [], [], false), { pause: [], start: [], held: [] })
assert.deepEqual(planNetwork([9], [], [], false).start, [], 'nor is a running one touched')

// --- Leaving the player -------------------------------------------------------
// It puts back what it found. The case this exists for: a download that was
// already running when Play was pressed — the rest of a season pack, a film
// somebody pressed Download on — was paused on the way out, every time.

function leaving(o: Partial<Parameters<typeof planRelease>[0]>) {
  return planRelease({ stream: false, finished: false, running: false, watched: false, ...o })
}
assert.equal(leaving({}), 'pause', 'a download the play started stops with it')
assert.equal(leaving({ running: true }), null, 'one running before Play goes on running')
assert.equal(leaving({ finished: true }), null, 'a finished one seeds on')
assert.equal(leaving({ stream: true }), 'delete', 'a stream is deleted')
assert.equal(leaving({ stream: true, running: true }), 'delete', 'whatever it was doing before')
assert.equal(leaving({ watched: true, finished: true }), 'delete', 'watched, by someone who keeps none of those')
// A pack reads as watched on the one episode filed under it.
assert.equal(leaving({ watched: true, running: true }), null, 'but never a download that was under way')

// --- Seek previews ------------------------------------------------------------

assert.deepEqual(streamParts(`${ENGINE}/torrents/12/stream/3`), { id: 12, index: 3 })
assert.equal(streamParts('https://debrid.example/file.mkv'), null, 'a plain url is not a stream')
// Same shape, another device's engine: its ids mean nothing to ours.
assert.equal(streamParts('http://192.168.0.191:3231/torrents/13/stream/6'), null, 'a cast mirror is not our stream')

// Two 1000-byte files, 20 pieces of 100 bytes over the pair. The second one
// starts at byte 1000, so piece 10.
const map = { start: 1000, length: 1000, total: 2000, pieces: 20 }
/** Bitfield from a list of piece indexes, MSB of each byte first. */
function bits(...have: number[]) {
  const bf = new Uint8Array(3)
  for (const i of have)
    bf[i >> 3]! |= 0x80 >> (i & 7)
  return bf
}

const all = bits(...Array.from({ length: 20 }, (_, i) => i))
assert.ok(haveAt(map, all, 0), 'a complete torrent previews anywhere')
assert.ok(haveAt(map, all, 1))

// Half the file: pieces 10-14 cover 0 to 0.5 of it.
const half = bits(10, 11, 12, 13, 14)
assert.ok(haveAt(map, half, 0.1), 'well inside what is downloaded')
assert.ok(!haveAt(map, half, 0.6), 'past it')
// 0.4 lands on piece 14, whose neighbour 15 is missing — a decoder reads into it.
assert.ok(!haveAt(map, half, 0.4), 'the edge is not previewed, only the middle')
// But the file's own first piece is previewable without piece 9, which belongs
// to a file the engine may never have been asked to download.
assert.ok(haveAt(map, half, 0), 'the very start needs nothing before it')
assert.ok(haveAt(map, bits(15, 16, 17, 18, 19), 1), 'and the end nothing after it')

// A hole left by seeking forward is not "downloaded up to here".
assert.ok(!haveAt(map, bits(10, 11, 15, 16, 17, 18, 19), 0.35), 'a gap reads as missing')

// An empty bitfield says no rather than throwing.
assert.ok(!haveAt(map, new Uint8Array(0), 0.5))

// What the subtitle sync may read: the unbroken stretch around the picture,
// less a piece at each end that isn't the file's own.
assert.deepEqual(heldAround(map, all, 0.5), [0, 1], 'a whole file is all of it')
assert.deepEqual(heldAround(map, bits(13, 14, 15, 16, 17), 0.5), [0.4, 0.7], 'a stream\'s window, shaved a piece each side')
assert.equal(heldAround(map, bits(13, 14, 15, 16, 17), 0.1), null, 'a position that isn\'t on disk has no stretch')
assert.deepEqual(heldAround(map, bits(10, 11, 12, 16, 17), 0.15), [0, 0.2], 'a gap ends it, and the file\'s own start is not shaved')
assert.equal(heldAround(map, new Uint8Array(0), 0.5), null)

// --- Seeding ------------------------------------------------------------------

const MBPS = 1024 ** 2
// Idle with nothing measured yet: probe unlimited, and never below the floor.
assert.equal(uploadLimit(0, false, true), null)
assert.equal(uploadLimit(0, false, false), 64 * 1024)
// A line that managed 4 MiB/s seeds at half that, a quarter of it while watching.
assert.equal(uploadLimit(4 * MBPS, false, false), 2 * MBPS)
assert.equal(uploadLimit(4 * MBPS, true, false), 1 * MBPS)
// Playback is never the probe: the stream is exactly what an open uplink hurts.
assert.equal(uploadLimit(4 * MBPS, true, true), 1 * MBPS)
// A slow line still seeds at the floor rather than at 12 KiB/s.
assert.equal(uploadLimit(100 * 1024, false, false), 64 * 1024)
// A limit set in settings wins over all of it — that is what "override" means.
assert.equal(uploadLimit(4 * MBPS, false, false, MBPS), MBPS)
assert.equal(uploadLimit(4 * MBPS, true, false, 8 * MBPS), 8 * MBPS, 'even where the app would back off')
assert.equal(uploadLimit(0, false, true, MBPS), MBPS, 'and it ends the probe')
assert.equal(uploadLimit(4 * MBPS, false, false, 0), 2 * MBPS, '0 means "work it out"')

// --- Sources ------------------------------------------------------------------
// The app ships with none and searches nothing until the user adds one, so the
// empty list has to fail loudly rather than look like "nothing found".

await assert.rejects(() => findReleases('tt0000001'), /No sources configured/)

// Whatever a user copies has to end up as a base we can append /stream/… to.
assert.equal(normalizeSource('  https://a.example/  '), 'https://a.example')
assert.equal(normalizeSource('https://a.example/manifest.json'), 'https://a.example')
assert.equal(normalizeSource('stremio://a.example/manifest.json'), 'https://a.example')
assert.equal(normalizeSource('STREMIO://a.example/Manifest.JSON'), 'https://a.example')
// The deep link the app registers for, which arrives in the same shape.
assert.equal(normalizeSource('ventic://a.example/manifest.json'), 'https://a.example')
assert.equal(normalizeSource('ventic://a.example/opt=x,y/manifest.json'), 'https://a.example/opt=x,y')
// A configured addon keeps its settings in the path — dropping them would
// silently hand back someone else's defaults.
assert.equal(normalizeSource('https://a.example/opt=x,y/manifest.json'), 'https://a.example/opt=x,y')
assert.equal(normalizeSource('https://a.example/opt=x/manifest.json?v=2'), 'https://a.example/opt=x')
// A configurable addon's settings page, copied out of the address bar once the
// settings were right — the settings are the path, and `/configure` is not.
assert.equal(normalizeSource('https://a.example/eyJ4IjoxfQ==/configure'), 'https://a.example/eyJ4IjoxfQ==')
assert.equal(normalizeSource('http://192.168.1.9:11470'), 'http://192.168.1.9:11470')
// A bare host is assumed to be https — that is what gets copied out of a forum
// post, and what a TV keyboard makes expensive to type in full.
assert.equal(normalizeSource('a.example'), 'https://a.example')
assert.equal(normalizeSource('a.example/opt=x/manifest.json'), 'https://a.example/opt=x')
// Not everything pasted in is a URL, and a sentence used to be accepted as one:
// the old test looked only as far as the first word, so `https://not a url at
// all` went into the list and every search after it failed talking about
// sources rather than about what was typed.
assert.equal(normalizeSource('not a url at all'), '', 'a sentence is not a source')
assert.equal(normalizeSource('https://a.example extra words'), '', 'nor a URL with something after it')
assert.equal(normalizeSource('https://'), '', 'nor a scheme on its own')
// Not URLs.
assert.equal(normalizeSource(''), '')
assert.equal(normalizeSource('   '), '')
// A scheme that was given and isn't one we speak is an answer, not an omission.
assert.equal(normalizeSource('ftp://a.example'), '')
assert.equal(normalizeSource('https://'), '')

// The same test, reached on its own by the two other places that take an address
// off somebody else: the playlist box in settings/sources.vue and `setupValue`,
// which is what a phone posts to the TV. Those used to carry a regex each — two
// copies of this one and a looser third, so a playlist URL with a space in it
// was accepted when typed on the set and refused when sent from a phone.
assert.equal(httpUrl('  https://a.example/list.m3u  '), 'https://a.example/list.m3u', 'trimmed, and kept')
assert.equal(httpUrl('http://192.168.0.9:8080/get.php?username=u&password=p'), 'http://192.168.0.9:8080/get.php?username=u&password=p', 'a query string is part of it')
assert.equal(httpUrl('https://a.example/a b.m3u'), '', 'a space is not escaped, so this is not an address')
assert.equal(httpUrl('file:///etc/passwd'), '', 'the fetch goes through Rust — only http(s) may reach it')
assert.equal(httpUrl('javascript:alert(1)'), '', 'nor a scheme that is not a fetch at all')
assert.equal(httpUrl(''), '')
// `normalizeSource` ends in it, so the two can never come apart.
assert.equal(normalizeSource('https://a.example'), httpUrl('https://a.example'), 'one rule, not two')

// Understanding a scheme is not enough to receive one. tauri-plugin-deep-link
// drops any URL whose scheme is missing from this list — on both the cold-start
// and the single-instance-forwarding path, and silently outside a debug build.
// `stremio` was absent for a while, which left the settings toggle claiming the
// scheme from the desktop while the app threw every link it got away.
const schemes: string[] = JSON.parse(
  await Bun.file('src-tauri/tauri.conf.json').text(),
).plugins['deep-link'].desktop.schemes
for (const scheme of ['ventic', 'stremio'])
  assert.ok(schemes.includes(scheme), `deep-link config must accept ${scheme}://`)

const realFetch = globalThis.fetch
/** Answers each URL from `replies`; anything unlisted is a source that's down. */
function stubFetch(replies: Record<string, unknown[]>) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    const hit = Object.entries(replies).find(([base]) => url.startsWith(base))
    if (!hit)
      return new Response('nope', { status: 502 })
    return Response.json({ streams: hit[1] })
  }) as typeof fetch
}

setSources(['https://a.example/', ' https://b.example ', ''])
stubFetch({
  'https://a.example': [streams[1], streams[4]], // bbb, eee
  'https://b.example': [streams[1], streams[0]], // bbb again, plus aaa
})
const merged = await findReleases('tt0000001')
assert.deepEqual(merged.map(t => t.hash), ['bbb', 'eee', 'aaa'], 'merged, deduped, first source first')

// Two sources offering the same link are one result, the same way two offering
// the same info hash are — a link has no hash to dedupe on.
stubFetch({
  'https://a.example': [linkStreams[0]],
  'https://b.example': [linkStreams[0], linkStreams[2]],
})
assert.deepEqual(
  (await findReleases('tt0000001')).map(t => t.url),
  ['https://debrid.example/dl/abc/Sintel.mkv', 'https://host.example/sintel-720.mp4'],
)

// A source that's down costs its own results and nothing else.
stubFetch({ 'https://b.example': [streams[0]] })
assert.deepEqual((await findReleases('tt0000001')).map(t => t.hash), ['aaa'])

// Every source down is an error — silently returning nothing reads as "no such film".
stubFetch({})
await assert.rejects(() => findReleases('tt0000001'), /No source answered/)

// In words, and never with the address: a debrid addon's is its user's key.
{
  const real = globalThis.fetch
  setSources(['https://addon.example/key=s3cret/manifest'])
  for (const [answer, said] of [
    [() => Promise.reject(new TypeError('Failed to fetch')), 'No source answered: addon.example can\'t be reached.'],
    [async () => new Response('<!DOCTYPE html>'), 'No source answered: addon.example sent something Ventic can\'t read. Check its address.'],
    [async () => new Response('', { status: 503 }), 'No source answered: addon.example answered HTTP 503'],
  ] as const) {
    globalThis.fetch = answer as unknown as typeof fetch
    await assert.rejects(() => findReleases('tt0000001'), { message: said })
  }
  globalThis.fetch = real
}

// Trailing slashes must not survive into the request path.
let asked = ''
globalThis.fetch = (async (input: string | URL | Request) => {
  asked = String(input)
  return Response.json({ streams: [] })
}) as typeof fetch
setSources(['https://a.example/'])
await findReleases('tt0000001', 2, 5)
assert.equal(asked, 'https://a.example/stream/series/tt0000001:2:5.json')
// A source saved before `normalizeSource` knew its shape is read through it now.
setSources(['https://a.example/opt=x/configure'])
await findReleases('tt0000001')
assert.equal(asked, 'https://a.example/opt=x/stream/movie/tt0000001.json')

// --- Playing what is already downloaded ---------------------------------------
// A film on the disk must play with no sources, no peers and no network at all:
// searching again is both slow and how you end up with a second copy of it.

const PACK = [
  { name: 'readme.txt', length: 10, included: true },
  { name: 'Sintel.2010.1080p.mkv', length: 2_000_000_000, included: true },
]

/**
 * How much of file 1 the engine holds, whether it holds the torrent, and
 * whether its metadata has arrived (a magnet is added long before its files are
 * known).
 */
const engine = { have: 2_000_000_000, held: true, meta: true, folder: '/x', state: 'live' }
let requests: string[] = []
/** The files the last `update_only_files` told the engine to fetch. */
let fetching: number[] = []

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input)
  requests.push(url)
  if (url.endsWith('/update_only_files'))
    fetching = JSON.parse(String(init?.body)).only_files
  // Deliberately upper-case where the caller remembers it lower-case: librqbit
  // and the addons do not agree on which, and a case-sensitive compare here
  // would silently re-download everything.
  const stats = { state: engine.state, finished: engine.have >= 2_000_000_000, file_progress: [10, engine.have] }
  const listed = { id: 7, info_hash: 'BBB', name: 'pack', output_folder: engine.folder, stats }
  if (url.startsWith(`${ENGINE}/torrents?with_stats`))
    return Response.json({ torrents: engine.held ? [listed] : [] })
  if (url === `${ENGINE}/torrents/7`)
    return Response.json({ ...listed, files: engine.meta ? PACK : [] })
  if (url.startsWith(`${ENGINE}/torrents?overwrite`))
    return Response.json({ id: 7, details: { name: 'pack', info_hash: 'bbb', files: PACK } })
  if (url.startsWith(ENGINE))
    return Response.json({})
  return Response.json({ streams: [streams[1]] }) // a source, if one is asked
}) as typeof fetch

setSources(['https://a.example'])
const cached = { hash: 'bbb', file: 1 }

const disk = await startTorrent({ imdbId: 'tt0000001', cached })
assert.equal(disk.id, 7)
assert.equal(disk.index, 1, 'the file it was played from, not the biggest one')
// The engine's own spelling, not the caller's: what comes back here is filed as
// the title's offline copy, and the store prunes that list by comparing it to
// the hashes the engine lists (see `prune`).
assert.equal(disk.hash, 'BBB')
assert.ok(!requests.some(u => u.startsWith('https://a.example')), 'nothing on disk is ever searched for')
assert.ok(!requests.some(u => u.includes('overwrite')), 'nor re-added to the engine')
assert.ok(requests.includes(`${ENGINE}/torrents/7`), 'it asked the engine what it actually holds')

// The downloads page plays by magnet and never by title, so nothing is filed
// under a key and `cached` is empty — the hash in the magnet is the only clue
// that this is the copy sitting on the disk. Re-adding it made librqbit re-open
// a torrent it was already serving, which is a finished film sitting through
// "fetching metadata" with every byte of it downloaded.
requests = []
const byMagnet = await startTorrent({ magnet: 'magnet:?xt=urn:btih:bbb&dn=pack&tr=udp%3A%2F%2Ftracker', fileIndex: 1 })
assert.equal(byMagnet.id, 7)
assert.equal(byMagnet.index, 1)
assert.ok(!requests.some(u => u.includes('overwrite')), 'a hash the engine holds is never re-added')

// Same again with nobody naming a file: the magnet says which torrent, and the
// pack's own contents say which file inside it.
requests = []
assert.equal((await startTorrent({ magnet: 'magnet:?xt=urn:btih:BBB' })).index, 1)
assert.ok(!requests.some(u => u.includes('overwrite')), 'and the case of the hash is not what decides it')

// Half-downloaded: the same release still beats searching for another one, and
// the engine picks up where it left off — told to, never re-added. Handing the
// magnet back made librqbit resolve metadata it was already holding, which on a
// release whose seeders have gone never returns: Play hung on "Fetching metadata
// from peers…" with no leash. A torrent that is already here is told what to
// fetch and started instead.
engine.have = 500_000_000
requests = []
const resumed = await startTorrent({ imdbId: 'tt0000001', cached })
assert.equal(resumed.id, 7)
assert.equal(resumed.index, 1)
assert.ok(!requests.some(u => u.startsWith('https://a.example')), 'the release is already decided')
assert.ok(!requests.some(u => u.includes('overwrite=true')), 'a torrent the engine holds is never re-added')
assert.ok(requests.some(u => u.includes('update_only_files')), 'told which file to fetch')
assert.ok(requests.some(u => u.includes('/start')), 'and started, in case it was paused')
// This pack was added whole, so it was fetching every file. Narrowed to the one
// played, the rest of a season someone was downloading stopped for good.
assert.deepEqual(fetching, [0, 1], 'a held pack keeps everything it was fetching')
// Decided off the engine's own list before this play started it, and it is
// what tells the player to leave it downloading on the way out.
assert.ok(resumed.running, 'a download under way says so')
engine.state = 'paused'
assert.ok(!(await startTorrent({ imdbId: 'tt0000001', cached })).running, 'one paused before Play goes back to paused')
engine.state = 'live'

// A magnet added seconds ago has no files yet, and there is nothing here to play
// from or to narrow. That one still has to go round by the engine and wait for
// the swarm, which is the only case the add is genuinely for.
engine.meta = false
requests = []
const waiting = await startTorrent({ imdbId: 'tt0000001', cached })
assert.equal(waiting.id, 7)
assert.ok(requests.some(u => u.includes('overwrite=true')), 'metadata still has to be fetched')
engine.meta = true

// Evicted since: the bytes are gone, so the sources are worth asking again —
// re-adding a hash nobody seeds any more would just hang.
engine.held = false
requests = []
const refound = await startTorrent({ imdbId: 'tt0000001', cached })
assert.equal(refound.hash, 'bbb')
assert.ok(requests.some(u => u.startsWith('https://a.example')), 'a copy that is gone is searched for again')
// The source said which file (fileIdx 3), so the add is narrowed to it from the
// start: added whole, an 86-film pack spent minutes hash-checking 269 GB.
assert.ok(requests.some(u => u.includes('overwrite') && u.includes('only_files=3')), 'narrowed on the add')
assert.ok(!refound.running, 'and one this play added is the play\'s to stop')

// A stream is deleted when the player closes, so `cached` forgets it — and a
// hand-picked 720p resumed as whatever the sources recommend. The pick is
// preferred while the source still lists it alive, and only then.
const engineFetch = globalThis.fetch
const dead = { ...streams[0]!, title: 'Sintel 2010 Bluray 2160p AV1 HDR10\n👤 0 💾 8.91 GB ⚙️ indexer-a' }
let offered = [streams[0], streams[1]]
let refused = false
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input)
  requests.push(url)
  if (url.startsWith('https://a.example'))
    return Response.json({ streams: offered })
  // An index out of range fails the whole add; the file is picked after it instead.
  if (refused && url.includes('only_files='))
    return Response.json({ human_readable: 'file id 3 is out of range' }, { status: 400 })
  return engineFetch(input, init)
}) as typeof fetch
assert.equal((await startTorrent({ imdbId: 'tt0000001' })).torrent?.hash, 'bbb', 'unpicked, 1080p beats 4k')
assert.equal((await startTorrent({ imdbId: 'tt0000001', prefer: 'AAA' })).torrent?.hash, 'aaa', 'the release picked by hand')
offered = [dead, streams[1]]
assert.equal((await startTorrent({ imdbId: 'tt0000001', prefer: 'aaa' })).torrent?.hash, 'bbb', 'unless its swarm is gone')
// --- A download folder that can't be written ----------------------------------
// The engine's refusal is JSON, and it was shown as JSON. An add that fails on
// the disk is nearly always a drive that isn't plugged in.
{
  const before = globalThis.fetch
  const said = 'error adding torrent: Permission denied (os error 13)'
  globalThis.fetch = (async () => Response.json({ error_kind: 'internal_error', human_readable: said, status: 400 }, { status: 400 })) as unknown as typeof fetch
  const refusal = () => addTorrent('magnet:?xt=urn:btih:aaa').then(() => '', (e: Error) => e.message)
  assert.equal(await refusal(), `Torrent engine said 400: ${said}`)
  setDownloadDir('/media/usb/Films')
  assert.match(await refusal(), /^Ventic can't write to \/media\/usb\/Films \(Permission denied\)\./)
  setDownloadDir('')
  globalThis.fetch = before
}

// --- Giving up on a release ---------------------------------------------------
// "Try a different release" in the player. A dead swarm is only ever found out
// by waiting on it, so the one thing this has to guarantee is that it does not
// hand the same release straight back — and every shortcut into `startTorrent`
// is a way back to it.
offered = [streams[0], streams[1]]
engine.held = true
engine.have = 2_000_000_000

assert.equal(
  (await startTorrent({ imdbId: 'tt0000001' })).torrent?.hash,
  'bbb',
  'the pick this title would otherwise get',
)
assert.equal(
  (await startTorrent({ imdbId: 'tt0000001', exclude: ['bbb'] })).torrent?.hash,
  'aaa',
  'given up on, the next best release plays instead',
)
assert.equal(
  (await startTorrent({ imdbId: 'tt0000001', exclude: ['BBB'] })).torrent?.hash,
  'aaa',
  'and the case it is remembered in does not decide it',
)
assert.equal(
  (await startTorrent({ imdbId: 'tt0000001', prefer: 'bbb', exclude: ['bbb'] })).torrent?.hash,
  'aaa',
  'a hand-pick would otherwise prefer it straight back',
)

// The bytes already on the disk are the shortest way back of all: a release that
// stalled still delivered the piece or two `cached` now names.
requests = []
const abandoned = await startTorrent({ imdbId: 'tt0000001', cached, exclude: ['bbb'] })
assert.equal(abandoned.torrent?.hash, 'aaa', 'nor is it resumed off the disk')
assert.ok(requests.some(u => u.startsWith('https://a.example')), 'the sources are searched instead')

// And the engine still holds it under its own name, which is the other way in.
assert.equal(
  (await startTorrent({ imdbId: 'tt0000001', named: () => ({ title: 'pack' }) })).torrent,
  null,
  'adopted by name when it has not been given up on',
)
assert.equal(
  (await startTorrent({ imdbId: 'tt0000001', named: () => ({ title: 'pack' }), exclude: ['bbb'] })).torrent?.hash,
  'aaa',
  'nor adopted back out of the engine by name',
)

// Nothing left to fall back to has to say so — and count what the sources really
// returned, not what survived the exclusions.
await assert.rejects(
  () => startTorrent({ imdbId: 'tt0000001', exclude: ['aaa', 'bbb'] }),
  /All 2 releases found/,
  'the last release given up on is not the same as no results',
)

// Back to where this section found it: the engine holding nothing, which is
// what the stream tests below are written against.
engine.held = false
engine.have = 500_000_000

refused = true
requests = []
assert.equal((await startTorrent({ imdbId: 'tt0000001' })).index, 1, 'a bad index still plays')
assert.ok(requests.some(u => u.includes('overwrite') && !u.includes('only_files')), 'added again without it')
// Added whole like that, it is still this play's own: narrowed to the film.
assert.deepEqual(fetching, [1], 'a pack this play added fetches the one file')
globalThis.fetch = engineFetch

// --- Streaming it instead -----------------------------------------------------
// A film this device can't keep is added to the streams folder, and that folder
// is the only thing that makes a torrent a stream (see `isStream`).
setStreamDir('/cache/ventic-streams')
requests = []
const asStream = await startTorrent({ imdbId: 'tt0000001', streamIf: () => true })
assert.ok(asStream.stream, 'played as a stream')
assert.ok(requests.some(u => u.includes(`output_folder=${encodeURIComponent('/cache/ventic-streams')}`)), 'into the streams folder')
// Started only once its window is on; until then it would fetch the whole film.
assert.ok(requests.some(u => u.includes('overwrite') && u.includes('paused=true')), 'and added paused')
assert.equal(asStream.length, 2_000_000_000, 'with its file\'s own length, for the bitrate')

// Asked twice: on the size the source gave, which decides the folder, and on the
// file once the engine has it.
requests = []
const sizes: number[] = []
const downloaded = await startTorrent({ imdbId: 'tt0000001', streamIf: bytes => {
  sizes.push(bytes)
  return false
} })
assert.deepEqual(sizes, [2.1 * 1024 ** 3, 2_000_000_000], 'the source\'s size, then the file\'s')
assert.ok(!downloaded.stream, 'and a film that fits is a download')
assert.ok(!requests.some(u => u.includes('paused=true')), 'which starts at once')

// A copy the engine already holds stays what it was: a download half-way done
// is not turned into a stream, and loses nothing it has.
engine.held = true
engine.have = 500_000_000
requests = []
const kept = await startTorrent({ imdbId: 'tt0000001', cached, streamIf: () => true })
assert.ok(!kept.stream, 'a download under way goes on downloading')
assert.ok(!requests.some(u => u.includes('output_folder')), 'in the folder it already had')

// And the other way about: a stream picked up again is still a stream. The
// folder is the only thing that says so, and getting it wrong is not cosmetic —
// `watch.vue` would put no buffer window on it and the whole film would come
// down into a cache that exists to hold minutes of one.
engine.folder = '/cache/ventic-streams/pack'
requests = []
const resumedStream = await startTorrent({ imdbId: 'tt0000001', cached, streamIf: () => false })
assert.ok(resumedStream.stream, 'a stream resumed is still a stream')
assert.ok(!requests.some(u => u.includes('output_folder')), 'and is not moved')
engine.folder = '/x'
setStreamDir('')

// --- A file the user already had ----------------------------------------------
// The whole of "play my own films": no folder scan, no filename parsing and no
// matching, because the path was handed in by someone who had already found the
// title. From there it is a stream like any other — but one that costs the
// engine, the sources, the disk budget and TMDB nothing at all.

engine.held = true
engine.have = 2_000_000_000
requests = []
const own = await startTorrent({ imdbId: 'tt0000001', local: '/films/The Searchers (1956).mkv', cached })
assert.equal(own.url, '/films/The Searchers (1956).mkv')
assert.equal(own.id, -1)
assert.equal(own.hash, '', 'nothing lands on disk, so there is no offline copy to file')
assert.equal(requests.length, 0, 'nothing is searched for, asked of the engine, or looked up')

// Attaching a file is a standing decision about the title; picking a release is
// a decision about this one play, so that still wins.
requests = []
assert.equal(
  (await startTorrent({ magnet: 'magnet:?xt=urn:btih:bbb', local: '/films/ignored.mkv' })).index,
  1,
  'a hand-picked release beats the attached file',
)

// --- Adopting a download nobody filed under a title ---------------------------
// A pasted magnet, or anything downloaded before the title had a cached entry,
// is still the copy that should play — and with no sources it is the only one.

engine.held = true
engine.have = 2_000_000_000
const HELD = { id: 7, info_hash: 'BBB', name: 'Sintel.2010.1080p.BluRay.x264', output_folder: '/x', stats: { file_progress: [10, engine.have] } }

globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input)
  requests.push(url)
  if (url.startsWith(`${ENGINE}/torrents?with_stats`))
    return Response.json({ torrents: engine.held ? [HELD] : [] })
  if (url === `${ENGINE}/torrents/7`)
    return Response.json({ ...HELD, files: PACK })
  if (url.startsWith(`${ENGINE}/torrents?overwrite`))
    return Response.json({ id: 7, details: { name: HELD.name, info_hash: 'bbb', files: PACK } })
  if (url.startsWith(ENGINE))
    return Response.json({})
  return Response.json({ streams: [streams[1]] })
}) as typeof fetch

requests = []
const adopted = await startTorrent({ imdbId: 'tt0000001', named: () => ({ title: 'Sintel', year: '2010' }) })
assert.equal(adopted.id, 7, 'the copy already on the disk')
assert.ok(!requests.some(u => u.startsWith('https://a.example')), 'a held copy is never searched for')

// A link the picker chose goes straight to the player: the engine never hears
// about it, so there is no metadata round trip, nothing to evict later, and
// nothing filed as this title's offline copy. It outranks the copy on disk for
// the same reason a magnet does — someone picked it by hand.
requests = []
const direct = await startTorrent({ url: 'https://debrid.example/dl/abc/Sintel.mkv', cached })
assert.equal(direct.url, 'https://debrid.example/dl/abc/Sintel.mkv')
assert.equal(direct.id, -1)
assert.equal(direct.hash, '')
assert.deepEqual(requests, [], 'the engine was not asked anything at all')

// Strict on purpose: a near-miss name would play the wrong film, which is worse
// than the search it saves.
requests = []
await assert.rejects(
  startTorrent({ imdbId: null, named: () => ({ title: 'Sintels', year: '2010' }) }),
  'a longer title is a different film',
)
await assert.rejects(
  startTorrent({ imdbId: null, named: () => ({ title: 'Sintel', year: '2016' }) }),
  'a remake is a different film',
)
await assert.rejects(
  startTorrent({ imdbId: null, named: () => ({ title: 'Sin', year: '2010' }) }),
  'short titles match far too much to adopt on a name',
)
// A pack only counts for an episode it actually holds — otherwise pickVideoFile
// falls back to the largest file and quietly plays the wrong one.
await assert.rejects(
  startTorrent({ imdbId: null, named: () => ({ title: 'Sintel' }), season: 2, episode: 5 }),
  'the episode is not in this pack',
)

// The title as TMDB spells it is read late, so a lookup still in flight when
// playback starts does not cost the adoption.
requests = []
let title: { title: string } | null = null
const promise = startTorrent({
  imdbId: async () => {
    title = { title: 'Sintel' }
    return 'tt0000001'
  },
  named: () => title,
})
assert.equal((await promise).id, 7, 'the name arrived with the lookup, and still adopted')
assert.ok(!requests.some(u => u.startsWith('https://a.example')), 'and the sources were never asked')

// --- Narrowing a torrent to the file being watched -----------------------------
// The engine refuses `update_only_files` outright while a torrent is still
// initialising, which is the state a magnet is in the moment the add answers.
// Giving up on that first refusal leaves the torrent un-narrowed, and watching
// one episode then pulls the whole season pack onto an 8 GB TV box.
let narrowing = 0
let narrowedTo: number[] = []
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  narrowing++
  if (narrowing === 1) {
    return Response.json(
      { human_readable: 'can\'t update initializing torrent' },
      { status: 500 },
    )
  }
  narrowedTo = JSON.parse(String(init?.body)).only_files
  return Response.json({})
}) as typeof fetch

await limitToFiles(7, [1, 4])
assert.equal(narrowing, 2, 'a refusal while initialising is retried, not swallowed')
assert.deepEqual(narrowedTo, [1, 4], 'and the second attempt narrows to the same files')

// --- What the engine says went wrong ------------------------------------------
// The stream endpoint answers 500 with "invalid state" for three unrelated
// failures. Guessing at which one it was is how every report of this arrived
// with nothing in it — the torrent itself is what has to be asked.
const stats = {
  state: 'live',
  error: null as string | null,
  progress_bytes: 1,
  finished: false,
  live: { download_speed: { mbps: 1 } },
}
// Answered the way librqbit really answers, which is the whole point of this
// block: stats come from the *list* and the detail route carries none at all.
// A stub that handed the same object to both hid the fact that every sentence
// below was unreachable in the app for as long as this test was green.
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = String(input)
  if (url.startsWith(`${ENGINE}/torrents?with_stats`))
    return Response.json({ torrents: [{ id: 7, info_hash: 'bbb', name: 'x', output_folder: '/x', total_pieces: 1, stats }] })
  return Response.json({ id: 7, info_hash: 'bbb', name: 'x', output_folder: '/x', total_pieces: 1, files: [] })
}) as typeof fetch

const streamed = `${ENGINE}/torrents/7/stream/1`
assert.equal(await engineReason(streamed), '', 'a torrent that is fine says nothing')
// Live, connected, and not one byte: nothing is broken and nothing can be
// fixed here — the release has no seeders, and that is what has to be said.
// What is *arriving*, not what has arrived: a pack holds bytes of the film
// somebody watched last week, so "it has some progress" said a stream that would
// never open was perfectly healthy.
stats.live.download_speed.mbps = 0
assert.equal(await engineReason(streamed), STALLED, 'a live torrent with nothing arriving is a dead swarm')
stats.progress_bytes = 0
assert.equal(await engineReason(streamed), STALLED, 'and one that never started at all')
stats.finished = true
assert.equal(await engineReason(streamed), '', 'a finished film fetches nothing and is not a dead swarm')
stats.finished = false
stats.live.download_speed.mbps = 1
stats.progress_bytes = 1
stats.state = 'initializing'
assert.equal(await engineReason(streamed), 'initializing')
stats.state = 'paused'
assert.equal(await engineReason(streamed), 'paused', 'paused serves headers and no bytes — say so')
stats.error = 'error writing to file 0'
assert.equal(await engineReason(streamed), 'error writing to file 0', 'a real error beats the state')
assert.equal(await engineReason('https://debrid.example/dl/abc.mkv'), '', 'nothing to ask about a link')

globalThis.fetch = realFetch
setSources([])

// `--live <source-url> <imdb-id>`: no source is baked in, so both are required.
const live = process.argv.indexOf('--live')
if (live !== -1) {
  const [base, imdbId] = process.argv.slice(live + 1)
  assert.ok(base && imdbId, 'usage: --live <source-url> <imdb-id>')
  setSources([base])
  const found = await findReleases(imdbId)
  const best = pickBest(found)
  console.log(`live: ${found.length} results, best = ${best?.quality} ${best?.size} ${best?.seeders} seeders (${best?.source})`)
  assert.ok(best, 'the source returned something playable')
}

console.log('torrents: ok')
