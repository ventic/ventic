import assert from 'node:assert'
import { chapterAt, readChapters, skippable } from '../app/utils/chapters'
import { deviceCodecs, exoEngine, hasNativePlayer, hasVideoOverlay, videoEngine } from '../app/utils/htmlvideo'
import { SLEEP_WARNING, sleepDue, sleepLeft } from '../app/utils/sleep'
import { nearestFrame, walkOrder } from '../app/utils/thumbs'
// Self-check for the <video> player backend: `bun scripts/check-player.ts`.
//
// The shim answers mpv's command/property protocol so one component drives
// either backend (app/utils/htmlvideo.ts). What's worth pinning down is the
// translation itself — a volume that's out by 100x or a `sid` that doesn't
// stick shows up as a silent film or missing subtitles, neither of which says
// which side got it wrong.
import './i18n-stub'

/** Just the surface `videoEngine` touches — a DOM would be a dependency for six properties. */
function fakeVideo() {
  const listeners: Record<string, (() => void)[]> = {}
  return {
    paused: true,
    currentTime: 0,
    duration: Number.NaN,
    volume: 1,
    muted: false,
    playbackRate: 1,
    readyState: 4,
    error: null as { code: number } | null,
    src: '',
    style: { objectFit: '' },
    buffered: { length: 1, start: () => 0, end: () => 90 },
    play() {
      this.paused = false
      return Promise.resolve()
    },
    pause() {
      this.paused = true
    },
    load() {},
    removeAttribute(name: string) {
      if (name === 'src')
        this.src = ''
    },
    addEventListener(name: string, fn: () => void) {
      (listeners[name] ??= []).push(fn)
    },
    /** Stand-in for the element firing one of its own events. */
    emit(name: string) {
      listeners[name]?.forEach(fn => fn())
    },
  }
}

const video = fakeVideo()

const player = videoEngine(video as any)

// Out here there is no Tauri at all, which is the same answer a browser gives
// and the reason `bun run dev` gets a working player.
assert.equal(hasNativePlayer(), false)
assert.equal(exoEngine(), null, 'and no Android bridge, so no ExoPlayer either')
// Nor a surface in front of the page: both platform questions have to answer no
// off Tauri, or the browser build punches holes for a window that isn't there.
assert.equal(hasVideoOverlay(), false)

// Nothing has been started, so nothing is running and nothing has failed.
assert.deepEqual(player.status(), { running: false, log_tail: null })

await player.start('http://127.0.0.1:3030/torrents/1/stream/0')
assert.equal(video.src, 'http://127.0.0.1:3030/torrents/1/stream/0')
assert.equal(video.paused, false, 'a started file plays')
assert.equal(player.status().running, true)

// --- Properties, as the poll reads them ---------------------------------------
video.currentTime = 42
video.duration = 5400
const p = player.props(['pause', 'time-pos', 'duration', 'volume', 'demuxer-cache-time', 'paused-for-cache'])
assert.equal(p.pause, false)
assert.equal(p['time-pos'], 42)
assert.equal(p.duration, 5400)
assert.equal(p.volume, 100, 'mpv counts volume to 100, the element to 1')
assert.equal(p['demuxer-cache-time'], 90, 'absolute, like mpv reports it — not a length')
assert.equal(p['paused-for-cache'], false)

// A duration the element hasn't worked out yet must read 0, not NaN: the seek
// bar divides by it.
video.duration = Number.NaN
assert.equal(player.props(['duration']).duration, 0)
video.duration = 5400

// Anything the shim can't produce is simply absent, exactly as mpv leaves a
// property it has no answer for.
assert.deepEqual(player.props(['mouse-pos']), {})

// A Dolby/DTS track the device can't decode plays silently and raises nothing,
// so zero decoded bytes is the warning. No counter at all must stay quiet — the
// alternative is telling every Firefox user their sound is broken.
assert.equal(player.props(['silent']).silent, false, 'no counter, no claim')
;(video as any).webkitAudioDecodedByteCount = 0
assert.equal(player.props(['silent']).silent, true)
;(video as any).webkitAudioDecodedByteCount = 4096
assert.equal(player.props(['silent']).silent, false)
delete (video as any).webkitAudioDecodedByteCount

// Buffered ranges that don't reach the playhead are somewhere else in the file.
video.currentTime = 600
assert.equal(player.props(['demuxer-cache-time'])['demuxer-cache-time'], 0)
video.currentTime = 42

// Starved of data mid-play is a stall; the same readyState while paused is not.
video.readyState = 1
assert.equal(player.props(['paused-for-cache'])['paused-for-cache'], true)
video.readyState = 4

// --- Commands, as the controls send them ---------------------------------------
player.command(['set_property', 'pause', true])
assert.equal(video.paused, true)
player.command(['set_property', 'time-pos', 120])
assert.equal(video.currentTime, 120)
player.command(['set_property', 'volume', 40])
assert.equal(video.volume, 0.4)
player.command(['set_property', 'volume', 250])
assert.equal(video.volume, 1, 'clamped, or the element throws and the volume sticks')
player.command(['set_property', 'speed', 1.5])
assert.equal(video.playbackRate, 1.5)
player.command(['set_property', 'mute', true])
assert.equal(video.muted, true)

// Crop-to-fill is mpv's `panscan`, and the element's own `object-fit`.
player.command(['set_property', 'panscan', 1])
assert.equal(video.style.objectFit, 'cover')
player.command(['set_property', 'panscan', 0])
assert.equal(video.style.objectFit, 'contain')

// Unknown commands are ignored rather than thrown: `keybind` has no window to
// bind on and `show-text` is drawn by the page.
assert.doesNotThrow(() => player.command(['keybind', 'MBTN_LEFT', 'cycle pause']))
assert.doesNotThrow(() => player.command(['show-text', 'hello', 1200, 0]))

// --- Subtitles ------------------------------------------------------------------
// `sub-add` adds *and* selects, which is what mpv does and what the menu counts
// on: picking a language has to switch to it in one step.
// Ids start above 1000 so they can never collide with a track ExoPlayer found
// inside the file, which the other backend merges into the same menu.
const first = player.command(['sub-add', 'https://subs/a.srt', 'cached', 'English', 'eng'])
assert.equal(first, 1001)
assert.equal(player.props(['sid']).sid, 1001)
player.command(['sub-add', 'https://subs/b.srt', 'cached', 'German', 'ger'])
assert.equal(player.props(['sid']).sid, 1002)

// The same file again re-selects it instead of stacking a duplicate track —
// which is what `cached` means, and what re-picking a language does.
assert.equal(player.command(['sub-add', 'https://subs/a.srt', 'cached', 'English', 'eng']), 1001)
const tracks = player.props(['track-list'])['track-list'] as { id: number, external?: boolean }[]
assert.equal(tracks.length, 2)
assert.ok(tracks.every(t => t.external), 'nothing here is muxed into the file')

player.command(['set_property', 'sid', 'no'])
assert.equal(player.props(['sid']).sid, 'no', 'subtitles off stays off')

// --- Ending, and failing ---------------------------------------------------------
video.emit('ended')
assert.deepEqual(player.status(), { running: false, log_tail: null }, 'playing out is not a failure')

await player.start('http://127.0.0.1:3030/torrents/1/stream/0')
video.error = { code: 4 }
video.emit('error')
assert.equal(player.status().running, false)
assert.match(player.status().log_tail ?? '', /x264/, 'the decode errors say what to do about it')

// Tearing down clears the source, and an engine that reports that as an error
// must not overwrite the real reason playback stopped.
player.stop()
assert.equal(video.src, '', 'the reader on the engine is let go of')
video.emit('error')
assert.equal(player.status().running, false)

// --- ExoPlayer, on Android --------------------------------------------------------
// The same protocol over a @JavascriptInterface instead of a DOM element, so
// most of it is Kotlin's problem (Player.kt) and untestable from here. What is
// worth pinning down is the half Kotlin is deliberately *not* told about:
// external subtitles belong to the page, so their ids have to survive the round
// trip and can never be confused with a track found inside the file.
const sent: unknown[][] = []
const bridge = {
  state: {
    'sid': 'no' as unknown,
    'aid': 1 as unknown,
    'track-list': [
      { id: 1, type: 'audio', title: 'EAC3 5.1' },
      { id: 2, type: 'sub', lang: 'eng' },
    ] as unknown,
  } as Record<string, unknown>,
  start() {},
  stop() {},
  command(json: string) {
    const cmd = JSON.parse(json) as unknown[]
    sent.push(cmd)
    if (cmd[0] === 'set_property')
      this.state[String(cmd[1])] = cmd[2]
    return 'null'
  },
  props(json: string) {
    const out: Record<string, unknown> = {}
    for (const name of JSON.parse(json) as string[]) {
      if (name in this.state)
        out[name] = this.state[name]
    }
    return JSON.stringify(out)
  },
  status: () => JSON.stringify({ running: true, log_tail: null }),
  codecs: () => JSON.stringify(['audio/eac3', 'video/hevc']),
}
;(globalThis as any).VenticPlayer = bridge

const exo = exoEngine()!
assert.ok(exo, 'the bridge being there is what decides, not the platform')

// A track inside the file is ExoPlayer's to select, and goes through untouched.
exo.command(['set_property', 'aid', 1])
assert.deepEqual(sent.at(-1), ['set_property', 'aid', 1])

// A downloaded one is not: the page draws it, so ExoPlayer's own text renderer
// has to go off or the two would draw over each other.
assert.equal(exo.command(['sub-add', 'https://subs/a.srt', 'cached', 'English', 'eng']), 1001)
assert.deepEqual(sent.at(-1), ['set_property', 'sid', 'no'])
assert.equal(exo.props(['sid']).sid, 1001, 'which ExoPlayer would otherwise report as off')

const merged = exo.props(['track-list'])['track-list'] as { id: number }[]
assert.deepEqual(merged.map(t => t.id), [1, 2, 1001], 'one menu, and no id used twice')

// Picking one of the file's own hands selection back to ExoPlayer.
exo.command(['set_property', 'sid', 2])
assert.deepEqual(sent.at(-1), ['set_property', 'sid', 2])
assert.equal(exo.props(['sid']).sid, 2)

// What `isAwkward` asks before demoting a release for a codec this device may
// well have — the whole reason a TV box stops being handed the x264 copy.
assert.ok(deviceCodecs()?.has('audio/eac3'), 'a box with Dolby says so')

// --- Seek previews ----------------------------------------------------------------
// The order frames get decoded in, and the stand-in shown while one still is.
// Both are arithmetic the player can't tell you it got wrong: it just quietly
// stops previewing.
const BUCKET = 5
const COARSE = BUCKET * 128

for (const duration of [7200, 1320, 300, 47, 5, 0]) {
  const order = [...walkOrder(duration, BUCKET, COARSE)]
  const seen = new Set(order)
  const want = Math.ceil(duration / BUCKET)

  assert.equal(seen.size, want, `${duration}s: every bucket reached`)
  for (let at = 0; at < duration; at += BUCKET)
    assert.ok(seen.has(at), `${duration}s: ${at} reached`)

  // The hover rounds down to a multiple of BUCKET. Land anywhere else and the
  // walk fills a cache the hover never reads.
  for (const at of seen)
    assert.equal(at, Math.floor(at / BUCKET) * BUCKET, `${duration}s: ${at} is on the grid`)

  // Re-walking earlier passes is what buys the subdivision; 8 passes over a
  // film is the ceiling, and it must not creep past that.
  assert.ok(order.length <= seen.size * 2 + 8, `${duration}s: ${order.length} steps for ${seen.size} frames`)
}

// Coarse first is the whole point: the opening pass has to span the film, not
// camp at the start, or the far half previews nothing until the walk gets there.
const twoHours = [...walkOrder(7200, BUCKET, COARSE)]
assert.ok(twoHours.slice(0, 12).some(at => at > 7200 * 0.8), 'the first pass reaches the end')
assert.equal(twoHours[1], COARSE, 'and it steps by the coarse stride, not the fine one')

const frames = new Map([[0, 'a.jpg'], [600, 'b.jpg'], [900, ''], [1200, 'c.jpg']])
assert.equal(nearestFrame(frames, 600, 60), 'b.jpg', 'its own frame wins')
assert.equal(nearestFrame(frames, 630, 60), 'b.jpg', 'a near one stands in')
assert.equal(nearestFrame(frames, 780, 60), null, 'nothing near enough to be worth showing')
// A position ffmpeg got nothing at is cached as '' — it is not a frame, and must
// never be handed back as one.
assert.equal(nearestFrame(frames, 900, 60), null, 'an empty is not a stand-in')
assert.equal(nearestFrame(frames, 890, 60), null)
assert.equal(nearestFrame(new Map(), 0, 60), null, 'an empty cache answers nothing')

// The bar's tooltips and the cast dialog are the overlays this repo doesn't own
// the markup of: Vuetify teleports them out of the player, so the cutout
// selector has to name Vuetify's own classes to get them punched out of mpv's
// window. A rename upstream would break that silently, and only on X11 and
// Win32 — the two targets a browser check can't see. It is not a small failure:
// an uncut dialog is one that dims the screen and then shows nothing.
const overlay = await Bun.file('node_modules/vuetify/lib/components/VOverlay/VOverlay.js').text()
assert.match(overlay, /'v-overlay--active': isActive/, 'vuetify still marks an open overlay the way the tracker looks for it')
const tooltipCss = await Bun.file('node_modules/vuetify/lib/components/VTooltip/VTooltip.sass').text()
assert.match(tooltipCss, /\.v-tooltip\n\s+> \.v-overlay__content/, 'and still nests the content one level inside it')
const mpv = await Bun.file('app/components/MpvPlayer.vue').text()
const surface = await Bun.file('app/composables/useNativeSurface.ts').text()
assert.match(surface, /const CUT = '\[data-cut\], \.v-overlay--active > \.v-overlay__content'/, 'and the tracker still looks for both')
assert.ok(!surface.includes('rootEl.value?.querySelectorAll'), 'scoped to the player, a teleported overlay is never found')
// A hole is cut as round as the control it is for, or each corner of a rounded
// panel is a notch of black page against the film. The radius is a field the
// page sends and serde reads by name — `#[serde(default)]` turns a rename into
// square corners with no error anywhere — and both backends that cut holes
// have to cut them from the one shape (`cargo test --lib player_cutout`).
assert.match(surface, /radius: Math\.round\(/, 'the page sends each hole\'s radius')
const cutoutRs = await Bun.file('src-tauri/src/player_cutout.rs').text()
assert.match(cutoutRs, /pub radius: u32/, 'and the Rust side reads it under that name')
for (const backend of ['player.rs', 'player_windows.rs']) {
  const src = await Bun.file(`src-tauri/src/${backend}`).text()
  assert.match(src, /flat_map\(Cutout::strips\)/, `${backend} cuts the rounded shape, not the bare rectangle`)
}
// The player has to be the only thing driving that surface, and to drive it
// through the one place the arithmetic lives: `player_start` places the window
// and the frame loop keeps it there, and a second copy of the scale maths in
// the component is exactly how those two came to disagree about where the
// picture is.
assert.ok(!/\bviewW:/.test(mpv), 'the component works the geometry out nowhere of its own')
assert.match(mpv, /surface\.measure\(\)!\.wire/, 'player_start sends what the frame loop sends')

// The other half of the same seam: Escape closes that dialog, and the player's
// page must not take the press as "leave the film" while one is up.
const watch = await Bun.file('app/pages/watch.vue').text()
assert.match(watch, /Escape' && !document\.querySelector\('\.v-overlay--active/, 'Escape closes an open dialog before it leaves playback')

// Keeping the screen on is three files agreeing on one string, and nothing
// compiles the agreement: the player invokes a command by name, lib.rs decides
// which names exist, and awake.rs is what runs. Rename any one of them and the
// call rejects into a `.catch(() => {})` — a film that plays perfectly and a
// screen that blanks twenty minutes in, on the two platforms mpv can't ask for
// itself (X11 embeds it in our window, macOS gives it no window at all).
const awake = await Bun.file('src-tauri/src/awake.rs').text()
const lib = await Bun.file('src-tauri/src/lib.rs').text()
assert.match(mpv, /invoke\('keep_awake', \{ on \}\)/, 'the player asks for it while playing')
assert.match(mpv, /invoke\('keep_awake', \{ on: false \}\)/, 'and gives it back on the way out')
assert.match(awake, /pub fn keep_awake\(on: bool\)/, 'awake.rs answers to that name')
assert.match(lib, /awake::keep_awake/, 'and lib.rs hands it to the frontend')
// Both halves of the pairing come off one expression, so a film that is up but
// paused releases it — mpv's own behaviour, and the difference between a screen
// timeout that works again after the credits and one that never does.
assert.match(mpv, /watch\(\(\) => started\.value && !paused\.value/, 'and pausing lets the screen go')

// Headphones unplugged mid-film are three backends and the page keeping one
// bargain. mpv that can't open an output drops the audio *track*, and then no
// output coming back is ever noticed — so each backend tells it to play into
// nothing instead, and the page, seeing `null`, asks it to look again. Leave the
// flag out of one and that platform's films go silent for good.
assert.match(await Bun.file('src-tauri/src/player.rs').text(), /"--audio-fallback-to-null=yes"/, 'X11 keeps the track when the output goes')
// An AppImage on a machine with no mpv: one word from Rust, a sentence here.
assert.match(await Bun.file('src-tauri/src/player.rs').text(), /ErrorKind::NotFound \{\s*return Err\("no-mpv"\.into\(\)\)/)
assert.match(await Bun.file('app/components/MpvPlayer.vue').text(), /String\(e\) === 'no-mpv'/, 'a missing mpv is said in words')
assert.match(await Bun.file('src-tauri/src/player_windows.rs').text(), /"--audio-fallback-to-null=yes"/, 'so does Windows')
assert.match(await Bun.file('src-tauri/src/player_macos.rs').text(), /set\("audio-fallback-to-null", "yes"\)/, 'and macOS')
assert.match(mpv, /POLLED = \[[^\]]*'current-ao'/, 'the poll asks where the sound is going')
assert.match(mpv, /p\['current-ao'\] === 'null'[^\n]*\n\s+ipc\(\['ao-reload'\]\)/, 'and has mpv look for an output while it is going nowhere')

// The pointer over the picture is the same shape of seam, and fails the same
// silent way. On X11 the arrow belongs to mpv's window rather than the page, and
// mpv itself will not hide it: its autohide only ever acts on a window holding
// the X input focus, which a `--wid` child never has. So the frontend has to say
// when, every backend has to answer to the name, and nothing compiles the
// agreement — a rename is an arrow sitting in the middle of a two-hour film.
assert.match(mpv, /invoke\('player_cursor', \{ visible: show \}\)/, 'the player asks for the pointer by name')
assert.match(mpv, /function hideChrome\(\) \{\n\s+ui\.value = false\n\s+showPointer\(false\)/, 'the chrome going away takes it with it')
assert.match(mpv, /function noteActivity\(\) \{\n\s+ui\.value = true\n\s+showPointer\(true\)/, 'and coming back brings it back')
assert.match(lib, /player::player_cursor/, 'lib.rs hands it to the frontend')
// A television's webview can hold a pointer position, and fires a leave at the
// bar sliding out from under it. Woken by raw `hovering`, the bar came straight
// back up every 6.5 s for the rest of the session, in every film.
assert.match(mpv, /const hovered = computed\(\(\) => hovering\.value && hoverable\.value\)/, 'where nothing can hover, nothing hovers')
assert.match(mpv, /watch\(\[started, paused, menu, hovered\], noteActivity\)/, 'and only hover that counts wakes the chrome')
assert.match(mpv, /!hovered\.value\)\n\s+startHide\(\)/, 'and the same hover is what holds it up')
for (const backend of ['player.rs', 'player_windows.rs', 'player_macos.rs', 'player_unsupported.rs']) {
  const src = await Bun.file(`src-tauri/src/${backend}`).text()
  assert.match(src, /pub fn player_cursor\(/, `${backend} answers to it — a backend without it does not compile`)
}
// X11 is the one that does real work, and it works by inheritance: mpv defines
// no cursor on its own window while it believes it has nothing to hide, so the
// blank one goes on the parent window this side owns.
const x11 = await Bun.file('src-tauri/src/player.rs').text()
assert.match(x11, /XDefineCursor\)\(self\.display, self\.window, self\.blank\)/, 'hiding defines the blank cursor on the embed window')
assert.match(x11, /XUndefineCursor\)\(self\.display, self\.window\)/, 'and showing hands it back to the webview\'s own')

// --- Software audio, for the decoder that says yes and then dies ------------------
// Android answers `format_supported=YES` for E-AC-3 on a device whose only
// decoder is the vendor's Dolby one, and that decoder then rejects the first
// frame of streams FFmpeg decodes without a complaint. There is no second
// decoder for `setEnableDecoderFallback` to reach for and usually no second
// audio track in the file, so one frame ended the whole film — which is exactly
// what "the same link plays in other apps" meant: every other player has FFmpeg.
//
// Four things have to agree here and nothing compiles the agreement. The .aar is
// built against one media3 and then loaded beside the Maven copy of the same
// classes, so bumping either side alone is a NoSuchMethodError at the first
// film. A renamed file is a build that never sees the module. And dropping
// either renderer mode leaves a fallback that still compiles and no longer
// falls back. Every one of those fails at runtime, on somebody's television.
const gradle = await Bun.file('src-tauri/gen/android/app/build.gradle.kts').text()
const recipe = await Bun.file('scripts/build/android/ffmpeg.ts').text()
const kotlin = await Bun.file('src-tauri/gen/android/app/src/main/java/com/ventic/app/Player.kt').text()

const versions = [...gradle.matchAll(/androidx\.media3:[\w-]+:([\d.]+)/g)].map(m => m[1]!)
assert.ok(versions.length >= 3, 'the media3 modules are still declared')
assert.equal(new Set(versions).size, 1, `every androidx.media3 module is on one version (found ${[...new Set(versions)].join(', ')})`)
assert.ok(recipe.includes(`const MEDIA3 = '${versions[0]}'`), 'and the .aar is built against that same one')

const aar = gradle.match(/implementation\(files\("libs\/([^"]+\.aar)"\)\)/)?.[1]
assert.ok(aar, 'the FFmpeg decoder .aar is on the classpath')
assert.ok(recipe.includes(aar!), 'and the build script writes that exact filename')
// Checked in, because CI only ever checks it out — it never builds one.
assert.ok(await Bun.file(`src-tauri/gen/android/app/libs/${aar}`).exists(), `libs/${aar} is committed`)

assert.match(kotlin, /EXTENSION_RENDERER_MODE_ON/, 'the device decoder is still tried first, so a receiver keeps its passthrough')
assert.match(kotlin, /EXTENSION_RENDERER_MODE_PREFER/, 'and the retry is what reaches for FFmpeg')
assert.match(kotlin, /FfmpegLibrary\.isAvailable\(\)/, 'which is skipped unless the library really shipped')

// ExoPlayer drops a video track no decoder takes without an error, and the film
// played as sound over black (an AV1 Silo on the Philips set). Exceeding the
// decoder's limits must still count as supported, or HEVC 4K on a 1080p-rated
// decoder — which plays — would be refused.
assert.match(kotlin, /isTypeSupportedOrEmpty\(C\.TRACK_TYPE_VIDEO, true\)/, 'a video track nothing on the device decodes fails the film instead of playing its sound over black')

// An XviD MP4 carries its decoder header only in-band, and media3 configures
// MediaCodec with a stray byte instead — Mpeg4Headers.kt puts the real one back.
// It only works on a route that reads through it, and a route that doesn't still
// compiles and still plays every other file: ExoPlayer.Builder falls back to its
// own factory, and the torrent one to its own extractors.
assert.equal(kotlin.match(/DefaultMediaSourceFactory\(activity, extractors\)/g)?.length, 2, 'both the plain and the torrent route read files through the XviD header fix')
assert.match(kotlin, /\.setMediaSourceFactory\(DefaultMediaSourceFactory\(activity, extractors\)\)/, 'and the plain one is the player\'s own')
assert.match(kotlin, /extractors by lazy \{ Mpeg4Headers\(DefaultExtractorsFactory\(\)\) \}/, 'which wraps the stock extractors')

// The same wrapper carries two Matroska fixes, measured on a BluRay x265 release
// that mpv played and the TV refused: a zlib-compressed PGS track (mkvmerge's
// default) threw and failed the whole film, and its 7.1 AAC, laid out by a PCE,
// read as 0 channels — so the track selector chose the stereo commentary.
const headers = await Bun.file('src-tauri/gen/android/app/src/main/java/com/ventic/app/Mpeg4Headers.kt').text()
assert.match(headers, /extractor is MatroskaExtractor\) \{\s*SkipsCompressed\(/, 'the stock Matroska reader is swapped for one that leaves out a track it can\'t decompress')
assert.match(headers, /C\.TRACK_TYPE_AUDIO -> Counted\(it\)/, 'and every audio track reads through the PCE channel count')
assert.match(headers, /class Counted\([\s\S]*?override fun durationUs\(durationUs: Long\) = out\.durationUs\(durationUs\)[\s\S]*?class SkipsCompressed/, 'which forwards the default method `by` leaves out')

// --- A link the source resolved itself is somebody else's host ------------------
// `waitForStream` is the one thing in the player bound by CORS, and it is the
// gate every stream passes before mpv or ExoPlayer is handed it. The local
// engine sends `Access-Control-Allow-Origin`; a debrid host, an IPTV panel and
// a cast mirror send nothing. Probed with the webview's own fetch they all
// throw, the retry loop swallows the throw, and a link that plays perfectly is
// reported as "could not be reached" fifteen seconds later — which is what
// every debrid release did. Nothing compiles this: the wrong fetch is still
// valid TypeScript and still passes on the engine, which is the one URL a
// developer tests with.
const probe = mpv.match(/async function waitForStream[\s\S]*?\n\}/)?.[0] ?? ''
assert.ok(probe, 'waitForStream is still the pre-flight before a stream is opened')
assert.match(probe, /tauriFetch/, 'a remote link is probed through Rust, where CORS does not apply')
assert.doesNotMatch(probe, /\bfetch\(url/, 'and never with the webview\'s own fetch')
assert.match(mpv, /import \{ fetch as tauriFetch \} from '@tauri-apps\/plugin-http'/, 'which is where that comes from')

// --- Chapters ------------------------------------------------------------------
// Only mpv reads them; the shim has no `chapter-list`, which is what keeps the
// skip button and the marks off Android and the browser.
assert.deepEqual(player.props(['chapter-list']), {})
assert.deepEqual(readChapters(undefined), [])

// What releases actually call these parts. Anime numbers its openings, a TV rip
// says Intro and Recap, and plenty number every chapter in front of its name.
for (const name of ['Intro', 'Opening', 'OP', 'OP1', 'Opening 2', 'Opening Credits', 'Recap', 'Previously on Lost', '01. Opening', '02 - Intro'])
  assert.equal(skippable(name), 'intro', name)
for (const name of ['Ending', 'ED', 'ED2', 'End Credits', 'Credits', 'Closing Credits', 'Outro', '05. Ending'])
  assert.equal(skippable(name), 'credits', name)
// A scene is not a title sequence, and a generic name is never a guess.
for (const name of ['Opening Night', 'Chapter 3', 'Part A', 'The Credit Card', 'Prologue', '', 'Preview'])
  assert.equal(skippable(name), null, name)

const list = readChapters([
  { title: 'Ending', time: 1300 },
  { title: 'Prologue', time: 0 },
  { title: 'Opening', time: 95.5 },
  { title: 'Part A', time: 185 },
  { time: 'nope' },
])
assert.deepEqual(list.map(c => c.time), [0, 95.5, 185, 1300], 'sorted, and an entry with no time is no chapter')
assert.deepEqual(chapterAt(list, 120, 1420), { title: 'Opening', time: 95.5, index: 1, end: 185, last: false })
assert.equal(chapterAt(list, 1400, 1420)?.end, 1420, 'the last one runs to the end of the file')
assert.equal(chapterAt(list, 1400, 1420)?.last, true, 'which is what makes credits there "next episode"')
assert.equal(chapterAt([{ title: 'Late', time: 30 }], 10, 100), null, 'before the first chapter there is none')

// The player reads them once the file is open and never off a hidden bar.
assert.match(mpv, /readChapters\(c\?\.\['chapter-list'\]\)/, 'the list comes from mpv\'s own property')
assert.match(mpv, /const second = computed\(\(\) => Math\.floor\(position\.value\)\)/, 'and the skip button follows whole seconds, not the frame clock')

// Crop-to-fill reaches ExoPlayer as the view's resize mode.
assert.match(kotlin, /"panscan" -> view\?\.resizeMode = if/, 'Player.kt answers panscan')

// --- The desktop's media controls ----------------------------------------------
// One command and one event between three files, and nothing compiles the
// agreement: a misspelling is a play key that does nothing, on a desktop the
// developer may not even have.
const media = await Bun.file('src-tauri/src/media.rs').text()
assert.match(lib, /media::media_session/, 'the command is registered')
assert.match(media, /pub (?:async )?fn media_session\(/, 'under the name it is registered by')
assert.match(mpv, /invoke\('media_session'/, 'and the player calls it by that name')
assert.match(media, /emit\("media:\/\/command"/, 'what the desktop asks for is emitted…')
assert.match(mpv, /listen<MediaCommand>\('media:\/\/command'/, '…and listened for under the same name')
assert.match(mpv, /invoke\('media_session', \{ now: null \}\)/, 'and leaving the player takes it off the bus')
for (const action of ['play', 'pause', 'toggle', 'stop', 'next', 'seek', 'to'])
  assert.match(mpv, new RegExp(`'${action}'`), `the player answers ${action}`)

// --- Android's media keys --------------------------------------------------------
// A phone's WebView never gives the page a media key, so MainActivity takes them
// while the player says it is up and dispatches them as keydowns. Four names
// across Kotlin, platform.ts and the player, and each key it sends has to be
// one the player answers — otherwise a headset's button does nothing, or goes
// to whatever app played last.
const activity = await Bun.file('src-tauri/gen/android/app/src/main/java/com/ventic/app/MainActivity.kt').text()
const platformTs = await Bun.file('app/utils/platform.ts').text()
assert.match(activity, /@JavascriptInterface\s+fun mediaKeys\(on: Boolean\)/, 'the bridge answers mediaKeys')
assert.match(platformTs, /bridge\(\)\?\.mediaKeys\?\.\(on\)/, 'platform.ts calls it by that name')
assert.match(mpv, /holdMediaKeys\(true\)/, 'the player holds the keys while it is up')
assert.match(mpv, /holdMediaKeys\(false\)/, 'and gives them back on the way out')
const handed = [...activity.matchAll(/KeyEvent\.KEYCODE_\w+ to "(\w+)"/g)].map(m => m[1]!)
assert.ok(handed.length >= 7, 'MainActivity names the keys it hands over')
for (const key of new Set(handed))
  assert.match(mpv, new RegExp(`\\b${key}: \\(\\) =>`), `the player answers ${key}`)

// And what never comes through a window — a Bluetooth headset's buttons, the
// Assistant's "pause" — goes to a media session, or to the last app that played.
assert.match(kotlin, /MediaSession\.Builder\(activity, p\)/, 'a film on screen is a media session')
assert.match(kotlin, /fun stop\(\) \{[\s\S]*?mediaSession\?\.release\(\)/, 'which goes with the film, so the next app to play gets the buttons back')
assert.match(kotlin, /mediaSession\?\.player = p/, 'and follows the player the software retry swaps in')

// --- The sleep timer -------------------------------------------------------------
assert.equal(sleepDue(null, 1000, false), '', 'no timer asks for nothing')
assert.equal(sleepDue('end', 1000, false), '', 'and "when this ends" is the end\'s to answer, not the clock\'s')
assert.equal(sleepDue(SLEEP_WARNING * 3, SLEEP_WARNING, false), '', 'two minutes out is too early to say')
assert.equal(sleepDue(SLEEP_WARNING * 3, SLEEP_WARNING * 2, false), 'warn', 'a minute out it says so')
assert.equal(sleepDue(SLEEP_WARNING * 3, SLEEP_WARNING * 2 + 1000, true), '', 'once')
assert.equal(sleepDue(5000, 5000, false), 'stop', 'and at the time it stops, warned or not: a laptop can wake up past it')
assert.equal(sleepLeft(61_000, 0), 2, 'minutes to go round up')
assert.equal(sleepLeft('end', 0), 0)
// Leaving is what saves the place and lets a television's screen go; a pause
// does neither there.
const sleepTimer = await Bun.file('app/composables/useSleepTimer.ts').text()
assert.match(sleepTimer, /ui\.sleep = null\s+ctx\.exit\(\)/, 'it leaves the player rather than pausing it')

// --- The second subtitle line -----------------------------------------------------
const second = await Bun.file('app/composables/useSecondSubtitle.ts').text()
assert.match(second, /'secondary-sid'/, 'the second line is mpv\'s own')
assert.match(second, /\['sub-add', source, 'auto'/, 'and adding a file for it never takes the main line away')
assert.match(mpv, /'secondary-sub-pos', pos/, 'which moves out from under the title bar')
assert.match(mpv, /'osd-margin-y', Math\.round\(top/, 'and so do the messages, which nearly always answer a button')
assert.match(mpv, /async function applySecondSub\(\)[\s\S]*?probeFiles\(hit\)/, 'put back by itself, it reads only what costs nothing')

// --- Interlaced video -------------------------------------------------------------
// Live channels and old broadcasts. `auto` looks at each frame, so a film that
// isn't interlaced is left alone.
assert.match(mpv, /'deinterlace', 'auto'/, 'mpv is asked to deinterlace what needs it')

// --- Resuming ---------------------------------------------------------------------
// A sample or a short cut played in the film's place: sought past its end, it was
// over as it opened, and the film filed as watched.
assert.match(mpv, /if \(saved && saved < duration\.value\) \{\s+seekTo\(saved\)/, 'a resume point this file never reaches is not one')

console.log('player: ok')
