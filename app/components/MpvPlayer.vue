<script lang="ts" setup>
import type { CastSubtitle } from '~/utils/cast'
import type { Chapter } from '~/utils/chapters'
import type { PlayerEngine } from '~/utils/htmlvideo'
import type { Channel } from '~/utils/iptv'
import type { KeyAction } from '~/utils/keys'
import type { Subtitle, SubtitleFile, SubtitleLanguage } from '~/utils/subtitles'
import type { Media } from '~/utils/tmdb'
import {
  mdiAlertCircleOutline,
  mdiAutoFix,
  mdiCancel,
  mdiCheck,
  mdiChevronDown,
  mdiChevronUp,
  mdiClose,
  mdiCrop,
  mdiEarHearing,
  mdiExitToApp,
  mdiFastForward10,
  mdiFolderOpenOutline,
  mdiFormatBold,
  mdiFullscreen,
  mdiFullscreenExit,
  mdiPause,
  mdiPlay,
  mdiPlaySpeed,
  mdiReload,
  mdiRestore,
  mdiRewind10,
  mdiSkipForward,
  mdiSkipNext,
  mdiSkipPrevious,
  mdiSleep,
  mdiSubtitles,
  mdiSubtitlesOutline,
  mdiSurroundSound,
  mdiSwapHorizontal,
  mdiVolumeHigh,
  mdiVolumeLow,
  mdiVolumeMedium,
  mdiVolumeOff,
} from '@mdi/js'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { fetch as tauriFetch } from '@tauri-apps/plugin-http'

// Player for the embedded native mpv engine. mpv renders into a surface that
// the Rust backend keeps glued to `boxEl` below (see `player_start` /
// `player_set_geometry`) — an X11 child window, a child HWND, or on macOS an
// NSOpenGLView libmpv hands its frames to.
//
// On the first two that surface paints ABOVE the webview, so the controls
// cannot simply be stacked over it in CSS. Instead every overlay marks itself
// `data-cut`: each frame their rectangles are measured and handed to the
// backend, which subtracts them from mpv's window. The page then shows through
// those holes — clicks included — while the video window itself never resizes,
// so nothing rescales when a bar slides in. macOS is the other way round (the
// view is *under* WebKit, as ExoPlayer's surface is under it on Android), and
// there the bars are ordinary DOM over a transparent page — see `overlay`.
//
// The native window knows nothing about page layout, so geometry is pushed every
// time the box moves *or* resizes. Position changes (window fullscreen,
// scrolling, a bar sliding) are invisible to ResizeObserver, hence the rAF loop.
const props = defineProps<{
  /** librqbit stream URL to play. Empty string = nothing selected. */
  src: string
  /** Live torrent status, shown while playback is stalled for data. */
  status?: string
  /**
   * Nothing has arrived from the swarm for a while — see `quiet` in watch.vue.
   * On its own that is not a fault (a finished film and a full stream buffer are
   * both silent); paired with a player that is starved, it is a dead release.
   */
  quiet?: boolean
  /**
   * …and there is something else to play. False for a bare magnet or a link,
   * where nothing was searched and there is no second release to fall back to,
   * so the notice explains and offers nothing.
   */
  pickable?: boolean
  /** Hold the OS window in fullscreen for as long as this player is mounted. */
  fullscreen?: boolean
  /**
   * What is being played, for the watch history. Without it playback is not
   * tracked at all — which is right for a bare magnet, where there is no title
   * to attach progress to.
   */
  media?: Media | null
  /** Offered on the end-of-playback screen. Absent for a movie, or a last episode. */
  next?: { to: string, label: string } | null
  /** What to look external subtitles up by. Without it, only the file's own tracks are offered. */
  imdbId?: string | null
  /** Fallback for the lookup: plenty of titles have no IMDb id on TMDB. */
  title?: string
  year?: string
  season?: number
  episode?: number
  /**
   * A live channel, so a wall clock reading `0:12 / 0:00` is a lie rather than
   * a measurement. Only the readout changes: the bar itself is left alone,
   * because a live HLS stream really does have a seekable window and mpv really
   * will scrub inside it — which is a DVR, not a bug.
   */
  live?: boolean
  /** The channels either side of this one, and which of them it is (-1 for none). */
  lineup?: Channel[]
  tuned?: number
  /**
   * Open at this many seconds instead of at whatever this device remembers.
   * Set only by a cast: the film was being watched on another device, and this
   * one's library has never seen it (see utils/cast.ts).
   */
  startAt?: number
}>()

/** Leave the player. The page owns where that goes back to — see `leave`. */
const emit = defineEmits<{ exit: [], another: [], tune: [at: number] }>()

/**
 * Which backend is behind these controls. Where mpv can be embedded it is;
 * elsewhere ExoPlayer or the page's own `<video>` opens the same stream URL and
 * answers the same commands (see utils/htmlvideo.ts), so everything below this
 * line is written once.
 *
 * The differences the rest of the file has to know about are exactly four: the
 * native window needs geometry and cutouts pushed at it, only mpv draws its own
 * OSD and subtitles, only the desktop has an ffmpeg to auto-sync with, and only
 * a hole in a native window has to be opaque.
 */
const native = hasNativePlayer()

/**
 * Does mpv's picture paint over this page (X11, Win32) or behind it (macOS)?
 * See `hasVideoOverlay`. Only where it is over does the page have holes to
 * punch, a pointer it cannot see, and bars that have to be opaque.
 */
const overlay = hasVideoOverlay()

/**
 * Android's backend: ExoPlayer on the device's own decoders, behind the same
 * protocol (see utils/htmlvideo.ts and Player.kt). Not `native` — it draws
 * nothing but the picture, so the OSD, the cues and every control below are the
 * page's exactly as they are for the `<video>` path. What it does share with mpv
 * is painting *outside* the webview, so the page has to be transparent down to
 * the box for any of it to be visible.
 */
const exo = hasExoPlayer()

/**
 * Is the picture painted behind the webview? ExoPlayer's surface and macOS's
 * mpv view both are, and the page's side of that is identical for the two: it
 * has to stop painting over the box (`ventic-video` below), and the taps land
 * on the page because there is no picture element under the finger.
 */
const behind = exo || (native && !overlay)

/** Watched from across a room, driven by a remote. Fixed for the session. */
const tv = isTv() === true

/**
 * A finger, not a pointer: a tap on the picture shows the chrome rather than
 * pausing, and two taps on a side seek — which is what every other player on a
 * phone does. How big anything is drawn is `big` below, not this.
 */
const touch = useMediaQuery('(pointer: coarse)')

/**
 * Does play/pause live in the bottom bar, dead centre, rather than in the
 * middle of the picture?
 *
 * Everywhere but a touchscreen. Where the picture is a native window over the
 * page it has to: the middle of the frame can only be an opaque hole, and an
 * opaque box over the film is a blindfold, not a control. A television lands in
 * the same place from the other end — a remote has no thumb to put in the
 * middle, and its d-pad arrives at the bar anyway. A desktop follows them
 * because that is where every player it sits beside keeps it, and a cluster
 * over the picture there was the one control up the longest. A phone is the
 * exception because it is the one screen with a thumb already resting in the
 * middle of it, and the one too narrow for a bar that holds everything.
 */
const barTransport = computed(() => overlay || tv || !touch.value)

/**
 * Sized for a thumb, or for a room. A television answers `pointer: fine` — it
 * has no pointer at all, and Android calls that fine — so it was getting the
 * 38px desktop buttons, aimed at from three metres away with a d-pad. Everything
 * a finger needs bigger, a remote needs bigger for the other reason, and volume
 * belongs to the set's own remote there exactly as it belongs to a phone's own
 * buttons. Only the *sizes* follow this; the tap gestures still follow `touch`,
 * because a remote has no fingers to double-tap with.
 */
const big = computed(() => touch.value || tv)

// Every overlay surface is opaque and hairline-bordered on purpose: it sits in a
// hole punched out of the native window, so what's behind it is the page, never
// the picture. A translucent fill or a box-shadow would be sliced off at the
// hole's edge, and the transitions slide rather than fade for the same reason.
// With no hole there is no edge to be sliced at, so the bars can sit over the
// picture the way every other player's do. No blur: a full-width backdrop
// filter over live video is exactly the frame budget a TV box hasn't got.
const SURFACE = computed(() => overlay ? 'bg-[#0e0f11] border-white/9' : 'bg-[#0e0f11]/85 border-white/9')

/** Square icon button in the bars and the menu head. */
const ICO = computed(() => `inline-flex items-center justify-center border-0 bg-transparent text-white opacity-86 transition-colors transition-opacity duration-120 hover:bg-white/12 hover:opacity-100 disabled:pointer-events-none disabled:opacity-30 rounded-full ${big.value ? 'h-11 min-w-11' : 'h-9.5 min-w-9.5'}`)

/**
 * The transport, dead centre. Play is where a remote lands and where a thumb
 * already is, so it is the biggest target on the screen rather than a 38px
 * square in a corner — and at ten feet that is the difference between pausing a
 * film and hunting for the button that would.
 */
const ROUND = 'inline-flex items-center justify-center border-0 rounded-full bg-white/10 text-white transition-colors duration-120 hover:bg-white/22 disabled:pointer-events-none disabled:opacity-30'
const SEEK_BTN = computed(() => `${ROUND} ${big.value ? 'h-13 w-13' : 'h-12 w-12'}`)
const PLAY_BTN = computed(() => `${ROUND} ${big.value ? 'h-17 w-17' : 'h-16 w-16'}`)
/** The same button in the bottom bar, where the row around it sets the scale. */
const BAR_PLAY = computed(() => `${ROUND} ${big.value ? 'h-13 w-13' : 'h-11 w-11'}`)

/** Filled button in the centre notice. */
const BTN = 'inline-flex items-center gap-1.5 border-0 rounded-full bg-white/12 px-3.5 py-1.75 text-label-large transition-colors duration-120 hover:bg-white/20'

/** One choice inside the speed / audio / subtitle menu. */
const MENU_ROW = computed(() => `flex w-full items-center justify-between gap-2.5 border-0 bg-transparent rounded-lg text-left text-label-large transition-colors duration-100 hover:bg-white/9 ${big.value ? 'px-3 py-3' : 'px-2.5 py-2'}`)

/** A named stepper inside the menu: the name, then less / the value / more. */
const STEP_ROW = 'flex items-center justify-between gap-3 px-2.5 py-1'

/** Section heading between groups of menu rows. */
const MENU_GROUP = 'px-2.5 pb-1 pt-2.5 text-label-small uppercase opacity-60'

/** Explanatory line where a menu group has nothing to list. */
const NOTE = 'px-2.5 py-2 text-body-small opacity-60'

const TIME = 'whitespace-nowrap text-body-medium tabular-nums'

// Slide rather than fade: a fading overlay would fade against black, not against
// the video, because the video isn't behind it — it's beside it, through a hole.
const SLIDE = 'transition-transform duration-180 ease-[cubic-bezier(0.32,0.72,0,1)]'

const rootEl = ref<HTMLElement | null>(null)
const boxEl = ref<HTMLElement | null>(null)
/** Where a d-pad enters the chrome: the centre play button. */
const playBtn = ref<HTMLButtonElement | null>(null)

const videoEl = ref<HTMLVideoElement | null>(null)
let engine: PlayerEngine | null = null
/** The no-sound notice is said once per file, not every poll. See `poll`. */
let silentSaid = false

const started = ref(false)
const busy = ref(false)
const waiting = ref(false)
const paused = ref(false)
const buffering = ref(false)
const ended = ref(false)
const duration = ref(0)
const position = ref(0)
const cacheEnd = ref(0)
const volume = ref(100)
const muted = ref(false)
const speed = ref(1)
const scrubbing = ref(false)
/** While the volume slider is being dragged, the poll must not fight it back. */
const volumeHeld = ref(false)
const errorMsg = ref('')
/** What mpv itself logged about it, under the sentence: for whoever is asked to help. */
const errorLog = ref('')

// Where the stream comes from — a fact about `props.src` and nothing else, and
// read by everything below from the spinner's wording to what a hover may decode.
/** The stream is the local engine's, rather than a link a source resolved itself. */
const fromEngine = computed(() => props.src.startsWith(ENGINE))

/**
 * The film is being served by the device that cast it here — `mirrored` reads
 * the mirror's own port off the URL (see utils/cast).
 *
 * Worth telling apart because everything this screen can say about a failure is
 * a sentence pointing somebody at a machine, and for a cast it is neither of the
 * other two: not this device's engine, and not the source's link. Saying either
 * sends them looking at the wrong one.
 */
const fromCast = computed(() => mirrored(props.src))

// ---------------------------------------------------------------------------
// Seek previews — the frame under the cursor, and what the engine actually
// holds. Both are `useSeekPreview`: it is ffmpeg and a piece bitfield, not
// playback. Built here rather than beside the seek bar because `heldSpan` is
// what the subtitle sync reads, and that is further up the file.
// ---------------------------------------------------------------------------
const { thumb, approx, onHover, warm, cancelThumbs, dropThumbs, heldSpan } = useSeekPreview({
  native,
  src: () => props.src,
  position,
  duration,
  started,
  fromCast,
})

// ---------------------------------------------------------------------------
// mpv IPC
// ---------------------------------------------------------------------------
async function ipc(command: unknown[]): Promise<any> {
  if (!native)
    return engine?.command(command) ?? null
  try {
    const res = await invoke<string>('player_ipc', { command: JSON.stringify({ command }) })
    return JSON.parse(res)
  }
  catch {
    return null // player briefly unavailable (starting/stopping) — ignore
  }
}

/** Several properties over one socket round trip. Missing/failed ones read null. */
async function readProps<T = Record<string, any>>(names: string[]): Promise<T | null> {
  if (!native)
    return (engine?.props(names) ?? null) as T | null
  try {
    return JSON.parse(await invoke<string>('player_props', { names }))
  }
  catch {
    return null
  }
}

/** Cursor position in the video window, on the backends that can say. See `poll`. */
interface Pointer { x: number, y: number, over: boolean }

async function readPointer(): Promise<Pointer | null> {
  // Only a surface in front of the page can swallow the cursor. A <video>, and
  // a picture painted behind the webview, both leave the pointer events to the
  // DOM, where they arrive here like any other.
  if (!overlay)
    return null
  try {
    return await invoke<Pointer | null>('player_pointer')
  }
  catch {
    return null
  }
}

/** The `<video>` path's OSD, since there is no mpv to draw one. */
const osdText = ref('')
/** How long the message on screen stays up — read by `startOsd` as it starts. */
const osdMs = ref(1200)
const { start: startOsd } = useTimeoutFn(() => (osdText.value = ''), osdMs, { immediate: false })

/**
 * Text over the video without a cutout: let mpv itself render it. The trailing 0
 * is the message's minimum OSD level — without it mpv defaults to level 1 and
 * drops the message, since we launch it with --osd-level=0.
 */
function osd(text: string, ms = 1200) {
  if (!started.value || !text)
    return
  if (native)
    return ipc(['show-text', text, ms, 0])
  notice(text, ms)
}

/** The page's own version of it, which is also the only one before there is a picture. */
function notice(text: string, ms: number) {
  osdText.value = text
  osdMs.value = ms
  startOsd()
}

// ---------------------------------------------------------------------------
// Tracks: subtitles (file's own + the release's + OpenSubtitles) and audio.
//
// `sub-add` takes an http URL, so nothing is ever downloaded to disk here — the
// engine's own stream endpoint serves the release's subtitle files the same way
// it serves the video.
// ---------------------------------------------------------------------------
interface Track { id: number, type: string, lang?: string, title?: string, external?: boolean, codec?: string, selected?: boolean }

const tracks = ref<Track[]>([])
const sid = ref<number | 'no'>('no')
const aid = ref<number | 'no'>('no')
const externals = ref<Subtitle[]>([])
/**
 * A file a cast arrived with, or the one kept for this film (see
 * `applyHanded`). Kept apart so the search that fills the menu later lists it
 * rather than replacing it.
 */
const handed = ref<Subtitle[]>([])
/** What this playback is filed under — `movie:603`, `tv:1396:2:3` — or '' with no title. */
const playKey = computed(() => props.media ? progressKey(props.media.type, props.media.id, props.season, props.episode) : '')
const subLoading = ref(false)
const subError = ref('')
/** Probed files per language name, filled the first time that language is used. */
const variants = ref<Record<string, SubtitleFile[]>>({})
const expanded = ref('')
const probing = ref('')
/** The downloaded file currently showing, which is what auto-sync works on. */
const activeUrl = ref('')

// ---------------------------------------------------------------------------
// Timing — all of it `useSubtitleSync`, which owns the delay, the rate and
// what the last pass had to say about them. Desktop only: it reads the audio
// with ffmpeg, and only a file we downloaded ourselves has cues to line up.
// ---------------------------------------------------------------------------
const {
  syncable,
  subDelay,
  subSpeed,
  syncing,
  syncWide,
  syncNote,
  guess,
  delayText,
  guessText,
  setDelay,
  setSubSpeed,
  nudgeDelay,
  resetSync,
  applyFit,
  autoSync,
} = useSubtitleSync({
  native,
  src: () => props.src,
  position,
  duration,
  activeUrl,
  heldSpan,
  ipc,
  osd,
})

let subsFetched = false
/** Set once mpv has the file open, which is when tracks and a duration exist. */
let loaded = false

// mpv runs with --no-config, so how subtitles look is entirely ours to set.
// Pushed once the file is open and again on every edit, which is what makes the
// settings page's preview honest: change the size mid-film and it changes.
const settings = useSettingsStore()
// `ui` below is whether the controls are showing; this is the app's.
const uiStore = useUiStore()
const library = useLibraryStore()

/**
 * The language the next film should open in — the settings page's own value, so
 * choosing here is choosing there. Two `useLocalStorage` refs on one key don't
 * see each other inside a document (the storage event is for other tabs), which
 * is why this is the store's ref rather than a second one.
 */
const subLang = toRef(settings, 'subLang')

const { height: boxHeight } = useElementSize(boxEl)

/** The second line, at the top of the picture. */
const secondLine = useSecondSubtitle({ native, ipc, readProps })
/**
 * The border box, for both of the two below: what has to be cleared is
 * everything that is drawn, and VueUse measures the content box unless told —
 * which left out the bar's padding and its border, 21px, and sat the panel
 * eleven pixels *inside* the bar rather than ten above it.
 */
const BORDER_BOX = { box: 'border-box' } as const
/** What the title bar takes off the top of the picture, near enough: 64 is what the panels leave it too. */
const TITLE_BAR = 64
/** The track/speed panel, measured because the subtitles have to clear it. */
const menuEl = ref<HTMLElement | null>(null)
const { height: menuHeight } = useElementSize(menuEl, undefined, BORDER_BOX)
/**
 * The bottom bar, measured: the panel sits a little above it and the subtitles
 * lift over it. Its last visible height is kept, because the bar is `v-show`n
 * and reads as 0 the instant it hides — and a subtitle line that dropped a
 * frame before the bar had gone was a jump, not a lift.
 */
const footerEl = ref<HTMLElement | null>(null)
const { height: footerHeight } = useElementSize(footerEl, undefined, BORDER_BOX)
const barHeight = ref(0)
watch(footerHeight, h => h && (barHeight.value = h))
const menuBottom = computed(() => barHeight.value + 12)
/** Is the chrome up? Declared here because `subPos` measures against it. */
const ui = ref(true)

// Which panel is open, and which tab of the subtitle one — here for the same
// reason. The rest of the panels' code is under "Menus" below.
type Menu = '' | 'subs' | 'audio' | 'speed' | 'sleep'
const menu = ref<Menu>('')
const SUB_TABS = [
  { value: 'language', title: () => $t('Language') },
  { value: 'look', title: () => $t('Appearance') },
  { value: 'timing', title: () => $t('Timing') },
] as const
type SubTab = typeof SUB_TABS[number]['value']
/** Choosing is what the subtitle panel is opened for, so it always opens there. */
const subTab = ref<SubTab>('language')
/** Which line the Language tab is choosing: the one at the bottom, or the second at the top. */
const SUB_LINES = [
  { value: 1, title: () => $t('Main') },
  { value: 2, title: () => $t('Second language') },
] as const
type SubLine = typeof SUB_LINES[number]['value']
const subLine = ref<SubLine>(1)
/** What that line is showing, for the ticks. */
const chosen = computed(() => subLine.value === 2 ? { sid: secondLine.sid.value, url: secondLine.url.value } : { sid: sid.value, url: activeUrl.value })
/**
 * The tab whose rows are on screen. The first visit to a tab is one painted
 * frame behind `subTab`: the tab row answers a press at once and the rows
 * follow, where before a press showed nothing until the whole next tab was
 * built. A tab once built is only hidden until the panel closes (`built`), so
 * going back to Appearance or Timing is a `v-show` and goes in the same frame
 * as the tab: on the test TV a frame of this panel is ~100ms of paint, and
 * waiting for a second one put their rows 250ms behind the press, where now
 * they arrive at 120-200. Language stays a frame behind: a row and a flag per
 * language, it is ~300ms to show however it is done, and sharing the frame only
 * took the tab's own answer from 90ms to 300.
 */
const pane = ref<SubTab>('language')
const built = reactive(new Set<SubTab>(['language']))
function showPane() {
  if (pane.value === subTab.value)
    return
  pane.value = subTab.value
  built.add(subTab.value)
  menuEl.value?.querySelector('[data-menu-list]')?.scrollTo({ top: 0 })
}
watch(subTab, tab => built.has(tab) && tab !== 'language' ? showPane() : requestAnimationFrame(() => setTimeout(showPane)))

/**
 * The Appearance tab is up. The line then sits exactly where it will once the
 * chrome has gone — no lift over the bar or the panel, and the bar put away
 * while the tab is open — because a position that can only be judged with the
 * panel shut is one being set blind.
 */
const styling = computed(() => menu.value === 'subs' && pane.value === 'look')

/**
 * Where the subtitle line goes. The bottom bar covers the bottom of the picture
 * and mpv draws underneath it, so while the chrome is up the subtitles move
 * above it rather than sitting behind it — and higher again for an open panel,
 * whose height is 0 with none mounted.
 */
const subPos = computed(() => styling.value
  ? settings.subs.position
  : subtitleLift(
      settings.subs.position,
      // A television's panel is full height and off to the right, so it is beside
      // the subtitles rather than over them; lifting for it would push the line to
      // the top of the picture to clear something that was never in the way.
      !tv && menuHeight.value ? menuBottom.value + menuHeight.value + 8 : ui.value ? menuBottom.value : 0,
      boxHeight.value,
    ))

watch(subPos, pos => {
  if (started.value && native)
    ipc(['set_property', 'sub-pos', pos])
})

/**
 * The second line's, as a share of the height from the top. Out from under the
 * title bar while that is up, which on two of the three desktops is a hole in
 * the very picture the line is drawn on. mpv places the *foot* of the text and
 * keeps the rest on screen, so the room it needs is the bar and two lines of
 * it (`sub-font-size` is for a frame 720 tall). The Appearance tab changes
 * nothing here: it puts the bottom bar away and leaves the title bar up.
 */
const secondPos = computed(() => ui.value && boxHeight.value
  ? Math.round(TITLE_BAR / boxHeight.value * 100 + (native ? settings.subs.size * 2.4 / 7.2 : 0))
  : 0)
watch([secondPos, secondLine.on], ([pos, on]) => {
  if (started.value && native && on)
    ipc(['set_property', 'secondary-sub-pos', pos])
})

/**
 * Where a message (`osd`) starts, in pixels from the top. Nearly every one
 * answers a button, and a button is only there with the title bar up — which
 * hid the lot of them, on every backend. mpv counts its margin in a frame 720
 * tall, as it does a font.
 */
const osdTop = computed(() => ui.value ? TITLE_BAR + 8 : 20)
watch([osdTop, boxHeight, started], ([top, height, on]) => {
  if (on && native && height)
    ipc(['set_property', 'osd-margin-y', Math.round(top / height * 720)])
})

function applySubtitleStyle() {
  // The other two backends draw their cues through the page, so styling is the
  // computed below and needs no pushing — it re-renders on the same edit.
  if (!started.value || !native)
    return
  for (const [name, value] of Object.entries(subtitleProps({ ...settings.subs, position: subPos.value })))
    ipc(['set_property', name, value])
}

watch(() => settings.subs, applySubtitleStyle, { deep: true })

// ---------------------------------------------------------------------------
// Levelling and the dialogue boost. All of it is `usePlayerAudio`: a per-title
// setting, and one chain built from it — the only thing this side has to do is
// tell it what mpv says it is decoding, which arrives on the poll.
// ---------------------------------------------------------------------------
const {
  audio,
  ownAudio,
  boostText,
  applyAudio,
  setLevel,
  nudgeBoost,
  useDefaultAudio,
  setLayout,
  forgetLayout,
} = usePlayerAudio({ native, started, media: () => props.media, ipc, osd })

// The subtitles the page draws itself, wherever mpv isn't drawing them. Both
// kinds arrive here: downloaded files as parsed cues, and a track muxed into the
// file as text ExoPlayer decoded and handed over. The `<video>` path has only
// the first — Chromium never hands out a muxed track, which is why its menu
// offers none.
/** Cues from a track inside the file, which only ExoPlayer can read out. */
const subText = ref('')
const cueText = computed(() => native
  ? ''
  // A muxed track is decoded by the backend that found it and handed over as
  // plain text, so both kinds are drawn right here in the user's own styling —
  // and the settings preview stays honest for either.
  // mpv shows a cue at `start * sub-speed + sub-delay`, so reading the cue list
  // at a given moment means undoing both — and the same two knobs auto-sync set.
  : captioned(subText.value || cueAt(probed(activeUrl.value)?.cues ?? [], (position.value - subDelay.value) / subSpeed.value)))

/** What `sub-filter-sdh` does for mpv, for the backends that draw their own. */
function captioned(text: string) {
  return settings.subs.hideCaptions ? stripCaptions(text) : text
}
/** The second line's, on its own timing: an offset set by ear was for the other file. */
const secondText = computed(() => native ? '' : captioned(cueAt(probed(secondLine.url.value)?.cues ?? [], position.value)))
const cueStyle = computed(() => subtitleCss(settings.subs, boxHeight.value))

/**
 * …or, while the Appearance tab is up and nobody on screen is talking, the
 * settings page's sample: a size changed between two lines of dialogue is a
 * change nobody sees. mpv draws its own and has no such line to show.
 */
const cueShown = computed(() => cueText.value
  || (styling.value && !native ? $t('It was the fall that killed him.\nNot the drop — the sudden stop.') : ''))

/**
 * Subtitle files that came inside the torrent, one row each. `startTorrent`
 * already downloaded the ones belonging to this video (see `pickSubtitleFiles`),
 * and the stream URL is what mpv opens — no OpenSubtitles, no matching a file to
 * a cut, and it works with no network at all once the torrent is done.
 *
 * The torrent and the file are read back out of `src` rather than passed in:
 * that URL is `…/torrents/{id}/stream/{index}` and nothing else ever plays here.
 */
const release = ref<{ file: Subtitle, lang: SubtitleLanguage }[]>([])
/**
 * The video file's own name, which is the only description of *this* cut we
 * have. Handed to the subtitle search as Stremio's `filename` extra so a
 * provider that matches on a release rather than on a title can use it.
 */
const videoName = ref('')

async function loadReleaseSubs() {
  release.value = []
  videoName.value = ''
  // Ours, or — for a film cast here — the sending device's mirror, which
  // answers the same questions read-only and has the files on its own disk.
  const own = streamParts(props.src)
  const parts = own ? { ...own, engine: ENGINE } : mirrorParts(props.src)
  if (!parts)
    return
  const files = (await torrentDetails(parts.id, parts.engine))?.files ?? []
  const video = files[parts.index]?.name ?? ''
  videoName.value = video
  release.value = pickSubtitleFiles(files, parts.index).map(i => {
    const f = files[i]!
    const lang = releaseSubtitle(f.components?.join('/') ?? f.name, video, streamUrl(parts.id, i, parts.engine))
    return { file: lang.files[0]!, lang }
  })
}

watch(() => props.src, loadReleaseSubs, { immediate: true })

/**
 * The language subtitles are chosen in goes on top — as it stood when the list
 * arrived, so picking another doesn't reshuffle the rows under the cursor. A
 * remote walks this a row at a time, and the one wanted was otherwise thirty
 * presses down an alphabet.
 */
const firstLang = ref('')
const subLanguages = computed(() => byLanguage(externals.value)
  .sort((a, b) => Number(b.name === firstLang.value) - Number(a.name === firstLang.value)))
const embedded = computed(() => tracks.value.filter(t => t.type === 'sub' && !t.external))
const audioTracks = computed(() => tracks.value.filter(t => t.type === 'audio'))
const subsOn = computed(() => sid.value !== 'no')

function trackLabel(t: Track) {
  const lang = t.lang ? langName(t.lang) : ''
  return [lang, t.title].filter(Boolean).join(' — ') || $t('Track {id}', { id: t.id })
}

async function refreshTracks() {
  const p = await readProps(['track-list', 'sid', 'aid'])
  if (!p)
    return
  tracks.value = Array.isArray(p['track-list']) ? p['track-list'] : []
  sid.value = typeof p.sid === 'number' ? p.sid : 'no'
  aid.value = typeof p.aid === 'number' ? p.aid : 'no'
}

/**
 * What to search by. A title that reached us through TMDB is already a title;
 * a magnet arrives as a raw release name, and handing
 * `House.of.the.Dragon.S01.1080p.BluRay.x265[eztv.re]` to a catalogue whole is
 * why one used to find no subtitles at all.
 *
 * The playing file is read for the episode as well as the release name, because
 * a season pack's name stops at "S01" and only the file inside it says which
 * episode is on — and for a magnet the route knows neither.
 */
const searchBy = computed(() => {
  const named = parseRelease(props.title ?? '')
  const file = parseRelease(videoName.value)
  return {
    title: named.title || (props.title ?? ''),
    year: props.year || named.year,
    season: props.season || file.season || named.season,
    episode: props.episode || file.episode,
  }
})

/** Nothing to search by at all — no id and no name. */
const unsearchable = computed(() => !props.imdbId && !props.title?.trim())

async function fetchExternals() {
  if (subsFetched || subLoading.value || unsearchable.value)
    return
  subLoading.value = true
  subError.value = ''
  try {
    const { title, year, season, episode } = searchBy.value
    const id = props.imdbId || await findImdbId(title, season > 0, year)
    // OpenSubtitles' own API, SubSource and SubDL can go by TMDB's id or by the
    // name, so no IMDb id leaves only the built-in addon out.
    const by = {
      subdl: settings.subdlKey,
      subsource: settings.subsourceKey,
      opensubtitles: useRuntimeConfig().public.OPENSUBTITLES_API,
      lang: subLang.value,
      tmdbId: props.media?.id,
      title,
      year,
    }
    if (!id && !by.subdl && !by.subsource && !by.opensubtitles)
      throw new Error($t('Couldn\'t match “{title}” to a title OpenSubtitles knows.', { title }))
    const found = await findSubtitles(id, season, episode, videoName.value, by)
    firstLang.value = langName(subLang.value)
    externals.value = [...handed.value, ...found]
    subsFetched = true
  }
  catch (e) {
    subError.value = e instanceof Error ? e.message : String(e)
  }
  finally {
    subLoading.value = false
  }
}

function setSid(id: number | 'no') {
  sid.value = id
  activeUrl.value = ''
  ipc(['set_property', 'sid', id])
}

async function useTrack(t: Track, line: SubLine = 1) {
  if (line === 2) {
    if (t.id === sid.value)
      return osd($t('Already the main subtitles'))
    settings.secondSub = t.lang ?? ''
    await secondLine.show(t.id)
    return osd($t('Second subtitles: {name}', { name: trackLabel(t) }))
  }
  // One track can't be both lines, and mpv leaves this one off to say so.
  if (t.id === secondLine.sid.value)
    await secondLine.show('no')
  // The timing was the file's it replaces: this one is cut to the picture.
  if (activeUrl.value) {
    setDelay(0)
    setSubSpeed(1)
  }
  setSid(t.id)
  disownSubtitle(playKey.value)
  if (t.lang)
    prefer(t.lang)
  osd($t('Subtitles: {name}', { name: trackLabel(t) }))
}

/**
 * Choosing a language here is choosing it in Settings — that was already true
 * (the key the player wrote was the only memory there was), it is only visible
 * now. Off means off next time as well, which is what clearing the remembered
 * language used to do.
 */
function prefer(code: string) {
  settings.autoSubs = true
  subLang.value = code
}

/** What Off took away, for the key that turned it off to give back. */
let before: { sid: number | 'no', url: string } | undefined

function subsOff(line: SubLine = 1) {
  secondLine.show('no')
  if (line === 2) {
    settings.secondSub = ''
    return osd($t('Second subtitles off'))
  }
  if (subsOn.value)
    before = { sid: sid.value, url: activeUrl.value }
  setSid('no')
  settings.autoSubs = false
  osd($t('Subtitles off'))
}

/**
 * Download this language's files so they can be told apart, once per language.
 * The video's own length goes in, because "is this file even for this video"
 * is the first thing that separates them — see `fitsRuntime`.
 */
async function probeFiles(lang: SubtitleLanguage) {
  const have = variants.value[lang.name]
  if (have)
    return have
  probing.value = lang.name
  try {
    const list = await probeLanguage(lang, duration.value)
    variants.value[lang.name] = list
    return list
  }
  finally {
    probing.value = ''
  }
}

function expand(lang: SubtitleLanguage) {
  expanded.value = expanded.value === lang.name ? '' : lang.name
  if (expanded.value)
    probeFiles(lang)
}

async function loadFile(file: Subtitle, lang: SubtitleLanguage, line: SubLine = 1) {
  if (line === 2)
    return loadSecond(file, lang)
  // A file whose name named no language must not wipe the remembered one.
  if (lang.code)
    prefer(lang.code)
  // Where the page draws the cues it has to hold them; mpv reads the URL itself
  // and only auto-sync wants a copy, which can arrive late. `probe` is cached,
  // so this costs nothing for a file the menu already listed.
  const cues = probe(file)
  if (!native)
    await cues
  // A metered file is listed unread and read for the first time here, so its
  // row learns what it runs to now — and says so if it is another cut.
  cues.then(read => {
    const list = variants.value[lang.name]
    if (list)
      variants.value[lang.name] = list.map(f => f.url === read.url ? read : f)
    // The one to put back next time, with or without a network.
    keepSubtitle(playKey.value, read)
  })
  // One that wouldn't download (five a day is easy to spend) has nothing to
  // hand over, and its url is a page, or an archive with somebody's key in it.
  const read = file.metered ? await cues : null
  if (read && !read.cues.length) {
    osd(read.error ?? $t('Unreadable'))
    return
  }
  // 'cached' re-selects this URL if it was added before, instead of stacking
  // a duplicate track every time the file is picked. A metered file reaches
  // mpv as its text, and the shims only keep the URL as a name.
  await ipc(['sub-add', native ? await mpvSource(file) : file.url, 'cached', lang.name, lang.code])
  activeUrl.value = file.url
  setDelay(0) // another file, its own timing
  setSubSpeed(1)
  syncNote.value = ''
  guess.value = null
  await refreshTracks()
  osd($t('Subtitles: {name}', { name: lang.name }))
}

/** The same for the second line, which has no timing to reset and isn't what this film is remembered by. */
async function loadSecond(file: Subtitle, lang: SubtitleLanguage) {
  const read = await probe(file)
  const list = variants.value[lang.name]
  if (list)
    variants.value[lang.name] = list.map(f => f.url === read.url ? read : f)
  if (!read.cues.length || !await secondLine.load(file, lang))
    return osd(read.error ?? $t('Unreadable'))
  if (lang.code)
    settings.secondSub = lang.code
  osd($t('Second subtitles: {name}', { name: lang.name }))
}

/**
 * Files of their own the user has put on this film. Read here and nowhere else:
 * the webview hands over the bytes and never a path, so they reach mpv as text
 * (`mpvSource`), and are kept with the film like any other pick.
 *
 * A name that says no language is taken for the one subtitles are chosen in,
 * which is what gets an old file its codepage right and brings it back next time.
 */
const ownSubs = ref<{ file: Subtitle, lang: SubtitleLanguage }[]>([])
const ownInput = ref<HTMLInputElement>()
/** Far over any subtitle, and under what a wrong pick — the film itself — would cost to read. */
const OWN_LIMIT = 20_000_000

async function addOwnSub(event: Event) {
  const input = event.target as HTMLInputElement
  const picked = input.files?.[0]
  if (!picked)
    return
  const code = releaseSubtitle(picked.name, videoName.value, '').code || subLang.value
  const file: Subtitle = {
    id: 'own',
    url: `own:${Date.now()}`,
    lang: code,
    name: picked.name,
    own: true,
    episode: searchBy.value.episode,
    download: async () => picked.size < OWN_LIMIT ? new Uint8Array(await picked.arrayBuffer()) : new Uint8Array(),
  }
  const read = await probe(file)
  // The same file twice is a change as far as the next pick is concerned.
  input.value = ''
  if (!read.cues.length)
    return osd($t('Unreadable'))
  const lang = { code, name: code ? langName(code) : picked.name, files: [file] }
  ownSubs.value = [{ file, lang }, ...ownSubs.value.filter(o => o.file.name !== picked.name)]
  await loadFile(file, lang, subLine.value)
}

async function useLanguage(lang: SubtitleLanguage, line: SubLine = 1) {
  if (line === 1)
    prefer(lang.code)
  // A track already in the file needs no download and is cut to this release.
  const own = (line === 1 || native) && embedded.value.find(t => t.lang && langName(t.lang) === lang.name)
  if (own)
    return useTrack(own, line)

  // The addon's own order is the id it matched on and nothing else: the file for
  // another cut, the hearing-impaired one and the right one arrive shuffled.
  // probeFiles reads them and puts one that covers this runtime on top.
  expanded.value = lang.name
  const list = await probeFiles(lang)
  const pick = list[0] ?? lang.files[0]
  if (pick)
    await loadFile(pick, lang, line)
}

/** Does this file look like it belongs to what's playing? See `fitsRuntime`. */
function fits(f: SubtitleFile) {
  return fitsRuntime(f, duration.value)
}

function setAudio(t: Track) {
  aid.value = t.id
  ipc(['set_property', 'aid', t.id])
  // The filters follow on the next poll — see `layout`, which is what notices
  // that another track is another channel layout.
  osd($t('Audio: {name}', { name: trackLabel(t) }))
  // For the title, not the file: the next episode of the pack opens on it too.
  if (props.media)
    settings.audioTrack[titleKey(props.media.type, props.media.id)] = { lang: t.lang, title: t.title, n: audioTracks.value.indexOf(t) }
}

/**
 * The track this title was last switched to, or else the one in the language
 * it was made in — see `chooseAudioTrack`. Once per file, and quietly: an OSD
 * saying the film is in the language it was made in is noise.
 */
let audioChosen = false
async function chooseAudio() {
  audioChosen = true
  await refreshTracks()
  const media = props.media
  if (!media || aid.value === 'no')
    return
  const id = chooseAudioTrack(audioTracks.value, aid.value, media.lang ?? '', settings.audioTrack[titleKey(media.type, media.id)])
  if (id !== undefined && id !== aid.value) {
    aid.value = id
    ipc(['set_property', 'aid', id])
  }
}

function toggleSubs() {
  if (subsOn.value)
    return subsOff()
  // Off took both lines away, so on brings both back.
  if (before) {
    settings.autoSubs = true
    setSid(before.sid)
    activeUrl.value = before.url
    osd($t('Subtitles on'))
    return applySecondSub()
  }
  const want = subLang.value && langName(subLang.value)
  const first = embedded.value.find(t => t.lang && langName(t.lang) === want) ?? embedded.value[0]
  const mine = releaseSub(want) ?? release.value[0]
  if (first)
    useTrack(first).then(applySecondSub)
  else if (mine)
    loadFile(mine.file, mine.lang).then(applySecondSub)
  else
    openMenu('subs')
}

/**
 * The release's own file in a given language, if it ships one. The name is
 * matched as well as the code, because plenty spell it out: `2_English.srt`
 * gives no code to compare, only the word.
 */
function releaseSub(want: string) {
  return release.value.find(r =>
    (r.lang.code && langName(r.lang.code) === want)
    || r.lang.name.toLowerCase().includes(want.toLowerCase()))
}

/**
 * The subtitles a cast arrived with, put on in place of this device's own
 * choice: the same file at the same timing as the screen it came from, found
 * without a search and read without a download. Nothing in Settings changes —
 * the sending screen's language is not this one's preference.
 */
async function applyHanded(h: CastSubtitle, own = false) {
  if (h.off)
    return setSid('no')
  if (h.file) {
    const { text, lang, name } = h.file
    const file: Subtitle = { id: 'handed', url: `handed:${Date.now()}`, lang, name, own, download: async () => new TextEncoder().encode(text) }
    const as = { code: lang, name: langName(lang) || name || $t('Subtitles'), files: [file] }
    if (own) {
      ownSubs.value = [{ file, lang: as }]
    }
    else {
      handed.value = [file]
      externals.value = [file, ...externals.value]
    }
    // No code, so the pick doesn't become this device's own language too.
    await loadFile(file, { ...as, code: '' })
  }
  else if (h.track) {
    const own = embedded.value.find(t => t.lang === h.track!.lang && (t.title ?? '') === (h.track!.title ?? ''))
      ?? embedded.value.find(t => t.lang === h.track!.lang)
    if (own)
      setSid(own.id)
  }
  setDelay(h.delay ?? 0)
  setSubSpeed(h.speed ?? 1)
}

/**
 * What a cast carries of the subtitles on screen — see `CastSubtitle`. A file
 * goes as its text; one too big to send leaves the choice to the other screen.
 */
function castSubtitle(): CastSubtitle | undefined {
  if (!subsOn.value)
    return { off: true }
  const timing = { delay: subDelay.value, speed: subSpeed.value, hideCaptions: settings.subs.hideCaptions }
  const file = activeUrl.value ? probed(activeUrl.value) : undefined
  if (file?.text && file.cues.length)
    return file.text.length < 1_000_000 ? { file: { lang: file.lang, name: file.name, text: file.text }, ...timing } : undefined
  const track = embedded.value.find(t => t.id === sid.value)
  return track ? { track: { lang: track.lang, title: track.title }, ...timing } : undefined
}

/** Once per playback: honour the chosen language, file first, addon last. */
async function applyPreferredSub() {
  // A cast brought its own, for this film and no other.
  const cast = uiStore.castSubtitle
  if (cast && cast.url === props.src) {
    uiStore.castSubtitle = null
    return applyHanded(cast.subtitle)
  }
  if (!settings.autoSubs)
    return
  const want = langName(subLang.value)
  // The file chosen for this film or episode before — at a pick, or with its
  // download (utils/offline): no search, no download, and no network needed.
  const kept = playKey.value ? await keptSubtitle(playKey.value) : undefined
  // One of their own comes ahead of the film's: whoever went and found a file
  // had seen what the film came with.
  if (kept?.own && (!want || !kept.lang || langName(kept.lang) === want))
    return applyHanded({ file: kept }, true)
  if (!want)
    return
  const own = embedded.value.find(t => t.lang && langName(t.lang) === want)
  if (own)
    return setSid(own.id)

  // Already on the disk and already cut to this encode — nothing to search for.
  const mine = releaseSub(want)
  if (mine)
    return loadFile(mine.file, mine.lang)

  if (kept && langName(kept.lang) === want)
    return applyHanded({ file: kept })

  await fetchExternals()
  const hit = subLanguages.value.find(l => l.name === want)
  if (hit)
    await useLanguage(hit)
}

/**
 * And the second line, where one is wanted: in the same order, but never at
 * the price of a download — a language set weeks ago is not a request to spend
 * one of today's on this film.
 */
async function applySecondSub() {
  if (!settings.autoSubs || !settings.secondSub || secondLine.on.value)
    return
  const want = langName(settings.secondSub)
  const own = native && embedded.value.find(t => t.lang && langName(t.lang) === want && t.id !== sid.value)
  if (own)
    return secondLine.show(own.id)
  const mine = releaseSub(want)
  if (mine)
    return void ((await probe(mine.file)).cues.length && secondLine.load(mine.file, mine.lang))
  await fetchExternals()
  const hit = subLanguages.value.find(l => l.name === want)
  const free = hit && (await probeFiles(hit)).find(f => f.cues.length && f.url !== activeUrl.value)
  if (free)
    await secondLine.load(free, hit)
}

// ---------------------------------------------------------------------------
// Menus. One panel, three lists — a popup would need its own cutout and a
// Vuetify overlay renders outside this root, where the tracker can't see it.
// `menu` and the subtitle panel's tabs are declared further up, by `subPos`.
// ---------------------------------------------------------------------------
const MENU_TITLES: Record<Exclude<Menu, ''>, () => string> = {
  subs: () => $t('Subtitles'),
  audio: () => $t('Audio'),
  speed: () => $t('Playback speed'),
  sleep: () => $t('Sleep timer'),
}
const menuTitle = computed(() => menu.value ? MENU_TITLES[menu.value]() : '')
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

/**
 * The button a panel was opened from, so closing it can hand focus back there:
 * the row that had focus unmounts with the panel, which dropped a remote onto
 * nothing — its next press had to find the bar all over again.
 */
let opener: HTMLElement | null = null

function closeMenu() {
  menu.value = ''
  const el = opener
  opener = null
  if (el?.isConnected && document.documentElement.classList.contains('dpad'))
    nextTick(() => el.focus({ preventScroll: true }))
}

function openMenu(name: Exclude<Menu, ''>) {
  if (menu.value === name)
    return closeMenu()
  menu.value = name
  subTab.value = 'language'
  subLine.value = 1
  pane.value = 'language'
  built.clear()
  built.add('language')
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  refreshTracks()
  if (name === 'subs')
    fetchExternals()
  // A remote opened this from the bottom bar and, without this, was still down
  // there: the panel was up but every arrow moved along the bar behind it, and
  // reaching the first row meant up (which lands on the close cross in the
  // header) and then down again. Land on the list, the way a dialog does.
  //
  // Only for the d-pad — `.dpad` is on <html> from the first arrow key (see
  // plugins/dpad.client.ts). A mouse or a keyboard shortcut has no such trouble
  // reaching a row, and taking focus there would hand them the space bar.
  if (document.documentElement.classList.contains('dpad'))
    nextTick(() => menuEl.value?.querySelector<HTMLElement>('[data-menu-list] button')?.focus({ preventScroll: true }))
}

function setSpeed(v: number) {
  speed.value = v
  ipc(['set_property', 'speed', v])
  osd(v === 1 ? $t('Normal speed') : $t('Speed {rate}×', { rate: v }))
}

/**
 * Left and right along the subtitle tabs change tab as they go. The open tab is
 * the row's only stop — the rest are tabindex -1, which the d-pad skips — so up
 * out of a list always lands on the tab already open, never on a neighbour that
 * would switch the panel under the cursor. At either end the key is left to the
 * d-pad.
 */
function onTabKey(e: KeyboardEvent) {
  const row = e.currentTarget as HTMLElement
  const ahead = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  // Order on screen, not in the DOM: a right-to-left language lays the row out
  // the other way round.
  const by = getComputedStyle(row).direction === 'rtl' ? -ahead : ahead
  const at = SUB_TABS.findIndex(t => t.value === subTab.value) + by
  if (!ahead || !SUB_TABS[at])
    return
  e.preventDefault()
  subTab.value = SUB_TABS[at].value
  ;(row.children[at] as HTMLElement).focus()
}

const { locale } = useNuxtApp().$i18n
const percent = (v: number) => new Intl.NumberFormat(locale.value, { style: 'percent' }).format(v)

/** The Appearance tab's numbers, on the settings page's own steps (SUBTITLE_STEPS). */
const LOOK: { key: keyof typeof SUBTITLE_STEPS, title: () => string, format?: (v: number) => string }[] = [
  { key: 'size', title: () => $t('Size') },
  { key: 'position', title: () => $t('Vertical position') },
  { key: 'background', title: () => $t('Background'), format: percent },
  { key: 'outline', title: () => $t('Outline') },
]

// The panel's steppers are the settings pages' own, which edit a number. These
// three are the ones that aren't simply one: a nudge says so on screen, and a
// font is a name.
const delay = computed({ get: () => subDelay.value, set: v => nudgeDelay(v - subDelay.value) })
const boost = computed({ get: () => audio.value.dialogue, set: v => nudgeBoost(v - audio.value.dialogue) })
const font = computed({
  get: () => SUBTITLE_FONTS.indexOf(settings.subs.font),
  set: (i: number) => (settings.subs.font = SUBTITLE_FONTS[i] ?? settings.subs.font),
})

// ---------------------------------------------------------------------------
// OS window fullscreen (the app window, not a CSS trick — mpv is a real window
// inside it, so faking it with fixed positioning would leave the title bar on top)
// ---------------------------------------------------------------------------
const windowFullscreen = ref(false)

async function setWindowFullscreen(on: boolean) {
  windowFullscreen.value = on

  // Android has no window to resize — the activity *is* the screen. What it
  // does have is system bars in the way and a rotation that should be locked
  // while a film is on, and the webview implements neither the Fullscreen API
  // nor screen.orientation.lock. MainActivity.kt exposes both instead.
  const android = (window as any).VenticScreen
  if (android?.setPlayerMode) {
    android.setPlayerMode(on)
    return
  }

  try {
    await useTauriWebviewWindowGetCurrentWebviewWindow().setFullscreen(on)
  }
  catch {
    // Not running under Tauri (plain `bun dev` in a browser) — nothing to do.
  }
}

function toggleFullscreen() {
  setWindowFullscreen(!windowFullscreen.value)
}

// ---------------------------------------------------------------------------
// The clock, and the surface. The clock runs on between polls, so the cues land
// on time and the seek bar moves on its own; and where mpv has a window, it is
// put where the box is, every frame, since the page can move under it at any
// time. That half is `useNativeSurface` — none of it is about playback.
// ---------------------------------------------------------------------------
const surface = useNativeSurface(boxEl, overlay)
const { waitForBox } = surface

let rafId = 0
let lastTick = 0

function runClock(now: number) {
  const dt = lastTick ? Math.min(0.25, (now - lastTick) / 1000) : 0
  lastTick = now

  if (!started.value)
    return

  // The <video> carries the real clock and reading it costs nothing, so its
  // position is taken rather than interpolated — the cues are drawn off this,
  // and a guess between polls would leave them up to 0.4s off the picture.
  // ExoPlayer's clock is a bridge call away, which is too much this often, so
  // that one runs forward and lets the poll correct it as mpv's does.
  const clock = exo ? undefined : videoEl.value?.currentTime
  if (clock != null) {
    if (!scrubbing.value)
      position.value = clock
  }
  else if (!paused.value && !buffering.value && !scrubbing.value && duration.value) {
    position.value = Math.min(duration.value, position.value + dt * speed.value)
  }
}

function frame(now: number) {
  rafId = requestAnimationFrame(frame)
  runClock(now)
  // The page's own <video> has no surface to chase: it is laid out by the page
  // like anything else. The string compare keeps this to one call per change.
  if (native && started.value)
    surface.push()
}

/**
 * Android has no surface to chase either, and there the loop itself was the
 * cost: a page that asks for the next frame is given one, sixty times a second
 * for the whole film, and a WebView's frame is the app's window drawn again over
 * the picture — on a television, by a GPU with nothing to spare — with not one
 * pixel in it changed. A timer moves the same clock and asks for no frame. Often
 * enough for a cue to be on time, and the page is drawn when one is.
 */
const { pause: stopClock, resume: startClock } = useIntervalFn(() => runClock(performance.now()), 50, { immediate: false })

// `poll` is a hoisted function declaration, so wiring the interval up here (of
// necessity, since start/stopPlayer below drive it) is safe.
const { pause: stopPoll, resume: startPoll } = useIntervalFn(poll, 200, { immediate: false })

/**
 * What the spinner says while a film is opening. Three different waits look
 * identical here and fail for three unrelated reasons — see `waitForStream`.
 */
const loading = computed(() => {
  if (!waiting.value)
    return native ? $t('Starting mpv…') : $t('Opening the stream…')
  if (fromEngine.value)
    return $t('Waiting for the torrent stream…')
  return fromCast.value ? $t('Waiting for the film from the other device…') : $t('Opening the stream…')
})

/**
 * librqbit answers the stream endpoint with HTTP 500 for a short window after a
 * torrent is (re-)added, while it initialises. mpv does not retry — it fails the
 * open in ~7ms and exits, leaving a black box at 0:00. So poll the endpoint for
 * a real byte before launching mpv.
 *
 * A direct link gets the same probe on a much shorter leash: it is either
 * serving or it isn't, and an expired one should say so rather than spend a
 * minute looking like it's buffering.
 *
 * A cast mirror is neither, and reading it as a link is what made casting look
 * broken. It *is* an engine warming up — the same librqbit, over a LAN — and it
 * is slower than ours because the first request is what wakes the file up:
 * measured on the television, the first byte took the full ten seconds a single
 * attempt is allowed and only the second one answered, which left three seconds
 * of the link's fifteen-second budget standing between a cast and a spinner that
 * never ends. It gets the engine's patience, since that is what it is.
 */
async function waitForStream(url: string, timeoutMs = 60000) {
  // A file on this disk is either there or it isn't, and there is nothing to
  // probe it with: a webview cannot `fetch` a path, so the probe would spend
  // its whole leash failing and then blame a source that was never involved.
  // mpv opens it and reports what happened, which is the better message anyway.
  if (!/^https?:/i.test(url))
    return { ok: true, status: 0, reason: '' }

  const local = url.startsWith(ENGINE)
  // An engine either way — ours over loopback, or another Ventic's over the LAN
  // — so both are worth waiting out. Only a host that is nobody's engine gets
  // the short leash.
  const deadline = Date.now() + (local || mirrored(url) ? timeoutMs : 15000)
  // The local engine sends CORS headers and nobody else does. A debrid link, a
  // channel and a cast mirror are all somebody else's host answering a
  // `tauri://` origin, so the webview's own fetch never sees the reply — it
  // throws, this loop swallows it, and a link that plays perfectly is reported
  // as "could not be reached". Through Rust that rule doesn't exist, which is
  // the same reason `iptv.ts` fetches a playlist that way. The stream itself
  // never comes this way: mpv, ExoPlayer and `<video>` open the URL themselves
  // and none of the three is bound by CORS either.
  const http = local || !('__TAURI_INTERNALS__' in globalThis) ? globalThis.fetch : tauriFetch
  let status = 0
  let reason = ''
  while (Date.now() < deadline) {
    try {
      // On a leash, because reading that one byte is the probe: a torrent
      // nobody is downloading — paused by `release`, or held back by "only on
      // Wi-Fi" — answers 206 and then sends nothing, for ever. Unbounded, the
      // player sat on that body with a spinner and no way to say why. Aborting
      // costs another turn of this loop, which the deadline still governs.
      const res = await http(url, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(10_000) })
      status = res.status
      if (res.ok || res.status === 206) {
        // Dropped, not read. Releasing the connection is still the point — so
        // librqbit isn't left holding a reader, and so an IPTV panel allowing one
        // connection has it free for the player — but a live channel ignores
        // Range and answers 200 with a body that never ends: reading it ran into
        // the timeout every turn and reported a playing channel as a failure.
        await res.body?.cancel().catch(() => {})
        return { ok: true, status, reason: '' }
      }
      // The engine puts a sentence in the body of its own errors, and it is the
      // only account of the failure anybody gets to read.
      reason = await res.json().then(body => String(body?.human_readable ?? '')).catch(() => '')
      // Waiting out a status only makes sense for the engine warming up. A
      // remote host answering 403 or 404 has already given its answer.
      if (!local && status >= 400 && status < 500)
        return { ok: false, status, reason }
    }
    catch {
      // Engine momentarily unreachable, or the read above ran out of leash —
      // keep waiting.
    }
    await new Promise(r => setTimeout(r, 400))
  }
  return { ok: false, status, reason }
}

// ---------------------------------------------------------------------------
// Watch state, keyed by title rather than by stream URL — the torrent id
// changes every time the same episode is re-added. The library store owns the
// rules (what counts as watched, what's worth resuming); this only reports
// where playback got to.
// ---------------------------------------------------------------------------
function saveProgress() {
  if (props.media && duration.value)
    library.record(props.media, props.season ?? 0, props.episode ?? 0, position.value, duration.value)
}

// Pausing is the moment a resume point is worth the most — someone who walks
// away mid-film may never give the ticker another two seconds.
watch(paused, () => saveProgress())

// ---------------------------------------------------------------------------
// Keeping the screen on
//
// Two hours of film is two hours of no input, which every idle timer reads as
// nobody being there — so the screen blanks, or the machine suspends, during the
// one thing the user is certainly still doing. mpv would normally tell the
// desktop that itself, but only from a window it owns: on X11 it is embedded in
// ours and does no more than poke the X server's own blanker, which no desktop
// of the last fifteen years asks; on macOS there is no mpv window at all, since
// we draw the frames. So the app says it — src-tauri/src/awake.rs, which is a
// no-op on the two platforms that already have an answer (Windows is mpv's,
// Android is MainActivity's FLAG_KEEP_SCREEN_ON — see `setPlayerMode`).
//
// Let go while paused, exactly as mpv does: a film stopped at the credits for an
// hour is not a reason to hold the display up. Off Tauri there is nobody to ask.
// ---------------------------------------------------------------------------
watch(() => started.value && !paused.value, on => {
  invoke('keep_awake', { on }).catch(() => {})
})

// ---------------------------------------------------------------------------
// Watch time
//
// A profile with a daily limit spends it here, on the same "a film is on" the
// screen is kept awake for — so pausing stops the clock. Out of time, the player
// leaves rather than covering itself: on a desktop the picture is a native
// window the page can't draw over, and leaving is what saves the position.
// ---------------------------------------------------------------------------
const profiles = useProfilesStore()
const TICK = 10

useIntervalFn(() => {
  if (!started.value || paused.value)
    return
  const before = profiles.left
  profiles.spend(TICK)
  if (before > 300 && profiles.left <= 300)
    osd($t('5 minutes of watch time left today'), 5000)
  if (profiles.timeUp)
    emit('exit')
}, TICK * 1000)

// ---------------------------------------------------------------------------
// The sleep timer — utils/sleep.ts, which ends the same way as the above.
// ---------------------------------------------------------------------------
const { sleep, sleepText, setSleep, sleepIn } = useSleepTimer({ started, ended, osd, exit: () => emit('exit') })

// ---------------------------------------------------------------------------
// The close button, which keeps the app running in the tray (app.vue). A film
// waits there where it was, and goes on downloading; one still opening is asked
// again once it is open (`loaded`), since mpv hears nothing before that. A
// channel has nothing to wait for, and paused it would hold the one stream many
// subscriptions allow.
// ---------------------------------------------------------------------------
watch(() => uiStore.inTray && started.value, gone => {
  if (gone && props.live)
    emit('exit')
  else if (gone && !paused.value)
    togglePlay()
})

/** One frame on, or back, pausing — a sign on a door, a face in a crowd. mpv's own, and only mpv's. */
function stepFrame(command: 'frame-step' | 'frame-back-step') {
  if (native)
    ipc([command])
}

// ---------------------------------------------------------------------------
// The sound against the picture. mpv's `audio-delay`, which a fresh mpv starts
// at zero — so it is this file's, like the subtitle delay. Neither ExoPlayer
// nor a <video> can hold the sound back, so the panel only offers it to mpv.
// ---------------------------------------------------------------------------
const audioDelay = ref(0)
const audioDelayText = computed(() => `${audioDelay.value > 0 ? '+' : ''}${audioDelay.value.toFixed(2).replace(/0$/, '')}s`)

function setAudioDelay(v: number) {
  audioDelay.value = Math.round(Math.max(-10, Math.min(10, v)) * 100) / 100
  ipc(['set_property', 'audio-delay', audioDelay.value])
  osd($t('Audio delay {delay}', { delay: audioDelayText.value }))
}

/** The stepper's model: a step is a nudge, so the OSD says where it landed. */
const audioDelayStep = computed({ get: () => audioDelay.value, set: setAudioDelay })

// ---------------------------------------------------------------------------
// Fitted, or cropped to fill — mpv's `panscan`, which the other two backends
// answer with their own (`object-fit`, ExoPlayer's resize mode). A setting
// rather than a toggle per film: it is the shape of the screen that wants it.
// ---------------------------------------------------------------------------
function applyFill() {
  ipc(['set_property', 'panscan', settings.fill ? 1 : 0])
}

function toggleFill() {
  settings.fill = !settings.fill
  applyFill()
  osd(settings.fill ? $t('Zoomed to fill') : $t('Fitted to the screen'))
}

// ---------------------------------------------------------------------------
// Chapters, and the parts of them nobody sits through twice. Only mpv reads
// chapters (see utils/chapters.ts), so elsewhere the list stays empty and none
// of this ever shows.
// ---------------------------------------------------------------------------
const chapters = ref<Chapter[]>([])

/**
 * The clock in whole seconds, which is all a chapter boundary needs. `position`
 * moves every frame, and the skip button reading it directly would re-render
 * this whole component at the frame rate for as long as it was up.
 */
const second = computed(() => Math.floor(position.value))
/** A number, so it only wakes anything up when the chapter actually changes. */
const chapterIndex = computed(() => chapterAt(chapters.value, second.value, duration.value)?.index ?? -1)

const skipTarget = computed(() => {
  const c = chapterAt(chapters.value, chapters.value[chapterIndex.value]?.time ?? -1, duration.value)
  const kind = c && skippable(c.title)
  if (!c || !kind)
    return null
  // Credits with nothing after them are the end of the episode, and what is
  // wanted then is the next one rather than the last few seconds of this.
  if (kind === 'credits' && c.last && props.next)
    return { label: props.next.label, to: props.next.to, end: c.end }
  return { label: kind === 'intro' ? $t('Skip intro') : $t('Skip credits'), to: '', end: c.end }
})

/**
 * The last minute of an episode, for a file that names no credits — which is
 * every file on a television, where nothing reads chapters. What is left by
 * then is credits often enough, and the next episode is what is wanted.
 */
const upNext = computed(() => props.next && duration.value > 600 ? { label: props.next.label, to: props.next.to, end: duration.value } : null)
const lastMinute = computed(() => !!upNext.value && duration.value - second.value <= 60)

/** Gone for the chapter's last few seconds: there is nothing left to skip by then. */
const skip = computed(() => (skipTarget.value && skipTarget.value.end - second.value > 3 ? skipTarget.value : null)
  ?? (lastMinute.value ? upNext.value : null))

function skipPart() {
  const target = skip.value
  if (!target)
    return
  // `replace`, as the ended screen's link does: skipping the credits into the
  // next episode is carrying on, not a page Back should return to.
  if (target.to)
    navigateTo(target.to, { replace: true })
  else
    seekTo(target.end)
}

/**
 * Next, or back: from more than a few seconds into a chapter, back restarts it,
 * which is what every player's previous-track has always done.
 */
function toChapter(by: 1 | -1) {
  const list = chapters.value
  const here = chapterAt(list, position.value, duration.value)
  const i = here?.index ?? -1
  const target = by > 0
    ? list[i + 1]
    : here && position.value - here.time > 3 ? list[i] : list[i - 1] ?? list[i]
  if (!target)
    return
  seekTo(target.time)
  osd(target.title || $t('Chapter {number}', { number: list.indexOf(target) + 1 }))
}

/** The seek bar's bubble: the time, and the chapter it is in where it has a name. */
function seekLabel(v: number) {
  const name = chapterAt(chapters.value, v, duration.value)?.title
  return name ? `${playtime(v)} · ${name}` : playtime(v)
}

// ---------------------------------------------------------------------------
// Channel up and down. The list is Live TV's, in the order it was left in, and
// the page is what goes to the next one: a channel is another URL, so it is
// another player, exactly as the next episode is.
// ---------------------------------------------------------------------------
const zappable = computed(() => (props.tuned ?? -1) >= 0 && (props.lineup?.length ?? 0) > 1)

/** The channel being stepped to, while the presses are still coming. */
let aim = -1

/**
 * Only once the presses stop. Every channel opened on the way past is a stream
 * asked for and thrown away, and a subscription that allows one at a time
 * answers the last of them with a refusal.
 */
const tuneIn = useDebounceFn(() => {
  if (aim >= 0)
    emit('tune', aim)
  aim = -1
}, 400)

function zap(by: 1 | -1) {
  if (!zappable.value)
    return
  const list = props.lineup!
  aim = ((aim < 0 ? props.tuned! : aim) + by + list.length) % list.length
  const name = list[aim]!.name
  if (started.value)
    osd(name, 2000)
  else
    notice(name, 2000)
  tuneIn()
}

const chapterMarks = computed(() => chapters.value.map(c => c.time).filter(t => t > 0))

// ---------------------------------------------------------------------------
// The desktop's own media controls — the play key, a headset's button, the
// widget in a panel (src-tauri/src/media.rs). What is on screen goes out; what
// they ask for comes back and is answered by the functions the bar's buttons
// call. MPRIS on Linux, and a no-op the platforms with no module yet.
// ---------------------------------------------------------------------------
/** Everything but the clock, which is pushed on its own beat below. */
const nowPlaying = computed(() => started.value
  ? {
      title: props.media?.title || props.title || '',
      subtitle: props.season && props.episode ? `S${props.season} E${props.episode}` : props.year ?? '',
      art: posterUrl(props.media?.poster, 'w342') ?? '',
      playing: !paused.value,
      can_next: !!props.next || zappable.value,
      can_previous: zappable.value,
    }
  : null)

function publish() {
  const now = nowPlaying.value
  invoke('media_session', { now: now && { ...now, position: position.value, duration: duration.value } }).catch(() => {})
}

watch(nowPlaying, publish, { deep: true })
// The widget runs its clock on from the last word; this keeps it honest
// across a stall it could not see.
useIntervalFn(() => started.value && !paused.value && publish(), 5000)

interface MediaCommand { action: 'play' | 'pause' | 'toggle' | 'stop' | 'next' | 'previous' | 'seek' | 'to', by?: number, at?: number }

function nextEpisode() {
  if (props.next)
    navigateTo(props.next.to, { replace: true })
}

function onMediaCommand(c: MediaCommand) {
  if (zappable.value && (c.action === 'next' || c.action === 'previous'))
    return zap(c.action === 'next' ? 1 : -1)
  noteActivity()
  if (!started.value)
    return
  if (c.action === 'toggle' || (c.action === 'play' && paused.value) || (c.action === 'pause' && !paused.value))
    togglePlay()
  else if (c.action === 'stop')
    emit('exit')
  else if (c.action === 'next')
    nextEpisode()
  else if (c.action === 'seek')
    seekBy(c.by ?? 0)
  else if (c.action === 'to')
    seekTo(c.at ?? 0)
}

/**
 * The same buttons on a keyboard or a remote, where the desktop hasn't taken
 * them first — a television's play/pause and its rewind and fast-forward
 * arrive here as keys, and nothing else in the app would answer them.
 */
const MEDIA_KEYS: Record<string, () => void> = {
  MediaPlayPause: () => onMediaCommand({ action: 'toggle' }),
  MediaPlay: () => onMediaCommand({ action: 'play' }),
  MediaPause: () => onMediaCommand({ action: 'pause' }),
  MediaStop: () => onMediaCommand({ action: 'stop' }),
  MediaTrackNext: () => onMediaCommand({ action: 'next' }),
  MediaTrackPrevious: () => onMediaCommand({ action: 'previous' }),
  ChannelUp: () => zap(1),
  ChannelDown: () => zap(-1),
  MediaFastForward: () => onMediaCommand({ action: 'seek', by: 10 }),
  MediaRewind: () => onMediaCommand({ action: 'seek', by: -10 }),
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
async function startPlayer() {
  if (busy.value)
    return
  busy.value = true
  errorMsg.value = ''
  errorLog.value = ''
  ended.value = false
  try {
    if (!props.src)
      return

    if (!await waitForBox()) {
      errorMsg.value = $t('The player area never got a size, so playback was not started.')
      return
    }

    // Never hand mpv a URL that isn't serving yet — it exits instantly on a 500.
    waiting.value = true
    const probe = await waitForStream(props.src)
    waiting.value = false
    if (!probe.ok) {
      if (fromEngine.value) {
        // What the engine itself says, before anything this screen would rather
        // guess. "It may still be fetching metadata from peers" was a guess, and
        // it was wrong for every failure that actually reaches users — a torrent
        // that errored on the disk, one left paused, one whose files were never
        // narrowed — all of which the engine names if it is asked. A report
        // saying only "HTTP 500" is a report nobody can act on.
        const said = await engineReason(props.src) || probe.reason
        errorMsg.value = said === STALLED
          ? $t('Nothing arrived from the swarm. This release has no seeders that will talk to this device, so try a different one.')
          : said
            ? $t('Torrent engine said {status}: {reason}', { status: probe.status, reason: said })
            : probe.status
              ? $t('The torrent stream isn\'t ready yet (engine replied HTTP {status}). It may still be fetching metadata from peers.', { status: probe.status })
              : $t('Could not reach the torrent engine on 127.0.0.1:3030.')
      }
      else if (fromCast.value) {
        // Nothing here is this device's to fix: the film is on the one that sent
        // it, and the ordinary way to lose it is that machine sleeping, leaving
        // the network, or being told to stop. Blaming "the source" sent people
        // to the Sources screen over a television that had gone to sleep.
        errorMsg.value = probe.status
          ? $t('The device this was cast from answered HTTP {status}. It may have stopped serving the film.', { status: probe.status })
          : $t('The device this was cast from couldn\'t be reached. Check it is still on and on this network.')
      }
      else if (props.live) {
        // Nothing was searched for, so there is nothing to search again: it is a
        // row in somebody's playlist, and a good part of any playlist is dead.
        errorMsg.value = probe.status
          ? $t('This channel answered HTTP {status}. It may be off the air, or your playlist may be out of date.', { status: probe.status })
          : $t('This channel could not be reached.')
      }
      else {
        // Debrid links are minted per request and go stale; searching again is
        // what mints a fresh one, so that's what the message has to ask for.
        errorMsg.value = probe.status
          ? $t('The link this source gave answered HTTP {status}. It may have expired, so search the sources again for a fresh one.', { status: probe.status })
          : $t('The link this source gave could not be reached.')
      }
      return
    }

    if (native) {
      // Measured now, not when the box was waited for: the window may have been
      // resized while the probe ran.
      await invoke('player_start', { url: props.src, ...surface.measure()!.wire })
    }
    else {
      engine ??= exoEngine() ?? videoEngine(videoEl.value!)
      await engine.start(props.src)
    }

    position.value = 0
    duration.value = 0
    cacheEnd.value = 0
    paused.value = false
    silentSaid = false
    started.value = true
    loaded = false
    audioChosen = false
    tracks.value = []
    sid.value = 'no'
    aid.value = 'no'
    activeUrl.value = ''
    before = undefined
    subText.value = ''
    secondLine.forget()
    chapters.value = []
    audioDelay.value = 0 // a fresh mpv starts in step
    forgetLayout() // a fresh mpv carries no filters either
    resetSync() // a fresh mpv starts at zero and knows nothing of this file
    surface.reset() // the next frame pushes geometry and shape for the new window

    // Clicks and the wheel land on the video window in front of the page, never
    // on the webview. On X11 that window is mpv's own, so it can answer them
    // itself and the poll notices what changed; on Windows mpv is handed a
    // disabled one and never sees them, and `nativeMouse` below takes over
    // instead. Where the picture is *behind* the page there is nothing to
    // arrange: the events were the document's all along.
    if (overlay) {
      ipc(['keybind', 'MBTN_LEFT', 'cycle pause'])
      ipc(['keybind', 'WHEEL_UP', 'add volume 5'])
      ipc(['keybind', 'WHEEL_DOWN', 'add volume -5'])
      // Windows' own media controls are mpv's there (`media-controls`, on by
      // default for mpv.exe), and arrive as these keys — which bind to nothing
      // under --no-input-default-bindings. Linux answers them through
      // media.rs instead, and never sends them here. Unverified on Windows.
      for (const key of ['PLAYPAUSE', 'PLAY', 'PAUSE'])
        ipc(['keybind', key, 'cycle pause'])
      ipc(['keybind', 'PLAYONLY', 'set pause no'])
      ipc(['keybind', 'PAUSEONLY', 'set pause yes'])
      ipc(['keybind', 'FORWARD', 'seek 10'])
      ipc(['keybind', 'REWIND', 'seek -10'])
    }

    startPoll()
  }
  catch (e) {
    started.value = false
    errorMsg.value = String(e) === 'no-mpv'
      ? $t('Ventic plays films with mpv, and this computer doesn\'t have it. Install mpv with your package manager, then try again.')
      : String(e)
  }
  finally {
    busy.value = false
  }
}

async function stopPlayer() {
  stopPoll()
  // `final`: the file really is being put down, not just ticked. That is the
  // difference between "watching this" and "watched this far" to a sync.
  saveProgress()
  started.value = false
  surface.reset()
  if (native)
    await invoke('player_stop').catch(() => {})
  else
    engine?.stop()
}

async function restart() {
  await stopPlayer()
  await startPlayer()
}

// ---------------------------------------------------------------------------
// Polling: playback props, plus a liveness check so a dead mpv reports itself
// instead of leaving a black rectangle behind.
// ---------------------------------------------------------------------------
const POLLED = ['pause', 'paused-for-cache', 'duration', 'time-pos', 'demuxer-cache-time', 'volume', 'mute', 'speed', 'mouse-pos', 'sub-text', 'audio-params/channels', 'audio-params/channel-count', 'aid', 'current-ao']

let tick = 0
let lastMouse = ''
let lastCursor = ''

async function poll() {
  if (!started.value)
    return

  // Where we are, every ten seconds: pausing, leaving and mpv going down write it
  // down as they happen, so this is for an app that goes down with it. Each one is
  // the whole history written to storage again.
  if (++tick % 50 === 0)
    saveProgress()
  // Every ~2s, confirm mpv is still alive.
  if (tick % 10 === 0) {
    const st = native
      ? await invoke<{ running: boolean, log_tail: string | null }>('player_status').catch(() => null)
      : engine?.status() ?? null
    if (st && !st.running) {
      stopPoll()
      started.value = false
      // mpv renders into a window *this* side created and mapped, and that
      // window outlives the process that was painting it: left up it is an
      // opaque black rectangle over the whole picture, hiding the very notice
      // that says what happened. The log tail is already in `st`, so there is
      // nothing left to read off the corpse.
      if (native)
        invoke('player_stop').catch(() => {})
      // Exiting after real playback is just end-of-file, not a failure.
      if (position.value > 0 && (duration.value === 0 || position.value >= duration.value - 2)) {
        ended.value = true
        // The one unambiguous "watched" signal — mpv played the file out.
        if (props.media)
          library.finish(props.media, props.season, props.episode)
      }
      else {
        saveProgress()
        const said = hostsOnly(st.log_tail?.trim() ?? '')
        errorLog.value = native ? said : ''
        errorMsg.value = (!native && said) || $t('Playback stopped unexpectedly.')
      }
      return
    }

    // A picture with no sound is a codec the device lacks, and it looks exactly
    // like a muted TV until something says so. See `silent` in htmlvideo.ts —
    // only the `<video>` path can be caught out this way: ExoPlayer has FFmpeg
    // behind every audio codec, and Player.kt fails a video track nothing on
    // the device decodes rather than playing its sound over black.
    if (!native && !exo && !silentSaid && position.value > 5) {
      silentSaid = !!(await readProps<{ silent: boolean }>(['silent']))?.silent
      if (silentSaid) {
        osd($t('No sound: this device can\'t decode this release\'s audio (Dolby or DTS). A release with AAC audio will play.'), 7000)
      }
    }
  }

  // Asked for together, not one after the other: they are different backends
  // and there is no reason for the cursor to wait on mpv's socket.
  const [p, cursor] = await Promise.all([readProps(POLLED), readPointer()])

  // The system's own answer to "where is the mouse", for backends that give one
  // (Windows). It is the same signal as mpv's `mouse-pos` below and is read the
  // same way, but it survives the pointer leaving the window and coming back —
  // which mpv's does not there, leaving the controls unable to un-hide again.
  if (cursor?.over) {
    noteVideoHover()
    const key = `${cursor.x},${cursor.y}`
    if (lastCursor && key !== lastCursor)
      noteActivity()
    lastCursor = key
  }

  if (!p)
    return

  if (typeof p.pause === 'boolean')
    paused.value = p.pause
  // mpv only raises `paused-for-cache` once playback has begun and the cache
  // then ran dry. While it is *opening* the file — headers, first bytes — it
  // says nothing at all, and the result was a black rectangle at 0:00 with no
  // notice on it and no way for `stuck` to ever fire. No clock yet is exactly
  // that state, and it is what the <video> shim already answers with
  // `readyState < 3`. Paused is nobody's stall, but `centre` and `stuck` check
  // that themselves.
  buffering.value = p['paused-for-cache'] === true || p['time-pos'] == null
  if (typeof p.duration === 'number')
    duration.value = p.duration
  if (typeof p.volume === 'number' && !volumeHeld.value)
    volume.value = Math.round(p.volume)
  muted.value = p.mute === true
  if (typeof p.speed === 'number')
    speed.value = p.speed
  cacheEnd.value = typeof p['demuxer-cache-time'] === 'number' ? p['demuxer-cache-time'] : 0
  subText.value = typeof p['sub-text'] === 'string' ? p['sub-text'] : ''

  // `runClock` moves it on between polls; only correct it once it has
  // really drifted, so the bar never stutters backwards a frame.
  if (!scrubbing.value && typeof p['time-pos'] === 'number' && Math.abs(p['time-pos'] - position.value) > 0.4)
    position.value = p['time-pos']

  // mpv's window swallows pointer events over the video, so its own cursor
  // position is the only way to notice the mouse moving there.
  const m = p['mouse-pos']
  if (m && typeof m.x === 'number') {
    // Every bar is a hole cut out of mpv's window, so a cursor mpv can see is a
    // cursor that is not on a bar. Trust that over `pointerleave`, which the
    // webview never gets for a pointer crossing into the native window.
    if (m.hover)
      noteVideoHover()
    const key = `${m.x},${m.y}`
    if (lastMouse && key !== lastMouse)
      noteActivity()
    lastMouse = key
  }

  // A layout is mpv's first word on the track it is actually playing, and the
  // audio filters are built from it. Only mpv answers these, so on the other
  // backends this never fires and the push below is the only one.
  setLayout(
    typeof p['audio-params/channels'] === 'string' ? p['audio-params/channels'] : '',
    typeof p['audio-params/channel-count'] === 'number' ? p['audio-params/channel-count'] : 0,
  )

  // Sound going nowhere: the output was unplugged, or switched, and nothing
  // opened in its place at that moment (`--audio-fallback-to-null`). mpv looks
  // only when asked, so ask until the headphones are back. A look that finds
  // nothing costs the picture nothing.
  if (p['current-ao'] === 'null' && tick % 10 === 0)
    ipc(['ao-reload'])

  // Tracks only exist once mpv has the file open, and a duration is the first
  // sign of that.
  if (!loaded && duration.value > 0) {
    loaded = true
    applySubtitleStyle()
    applyAudio()
    applyFill()
    readProps(['chapter-list']).then(c => (chapters.value = readChapters(c?.['chapter-list'])))
    // Half the channels on an IPTV list are 1080i, which on a computer's screen
    // is every moving edge drawn as a comb. 'auto' works on frames that say they
    // are interlaced and leaves a film alone. Asked for here rather than on the
    // command line, where an mpv too old to know 'auto' would refuse to start.
    if (native)
      ipc(['set_property', 'deinterlace', 'auto'])
    await refreshTracks()
    applyPreferredSub().then(applySecondSub)
    const saved = props.startAt || (props.media ? library.resumeAt(props.media, props.season, props.episode) : 0)
    // Not past the end of what is playing: a sample, or somebody's short cut, in
    // place of the film was over as it opened, and the film marked as watched.
    if (saved && saved < duration.value) {
      seekTo(saved)
      osd($t('Resumed at {time}', { time: playtime(saved) }), 2500)
    }
    if (uiStore.inTray && !paused.value)
      togglePlay()
  }
  // A track playing is the first sign there are tracks to choose between, and
  // not the length: ExoPlayer can know that a beat before it lists them, and
  // the page's <video> never lists any.
  if (!audioChosen && typeof p.aid === 'number')
    await chooseAudio()
}

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
function togglePlay() {
  paused.value = !paused.value
  ipc(['set_property', 'pause', paused.value])
}

function seekTo(t: number) {
  position.value = Math.max(0, Math.min(duration.value || t, t))
  ipc(['set_property', 'time-pos', position.value])
  // A widget's progress bar only hears of a jump when it is told.
  publish()
}

function seekBy(delta: number) {
  seekTo(position.value + delta)
  osd(`${playtime(position.value)} / ${playtime(duration.value)}`)
}

function setVolume(v: number) {
  volume.value = Math.round(v)
  muted.value = false
  ipc(['set_property', 'mute', false])
  ipc(['set_property', 'volume', volume.value])
}

function toggleMute() {
  muted.value = !muted.value
  ipc(['set_property', 'mute', muted.value])
  osd(muted.value ? $t('Muted') : $t('Volume {level}%', { level: volume.value }))
}

const volumeIcon = computed(() => {
  if (muted.value || volume.value === 0)
    return mdiVolumeOff
  if (volume.value < 34)
    return mdiVolumeLow
  return volume.value < 67 ? mdiVolumeMedium : mdiVolumeHigh
})

// ---------------------------------------------------------------------------
// Auto-hiding chrome
// ---------------------------------------------------------------------------
/**
 * How long the chrome stays up with nobody doing anything. A remote is slower
 * than a mouse — you look at the button, move to it, then press — and the bars
 * going away mid-aim on a television is what makes one feel broken, so a set
 * gets more than twice as long.
 */
const IDLE_MS = isTv() ? 6500 : 2800
const hovering = ref(false)
/**
 * Is there a pointer that can hover at all? A television answers `hover: none`,
 * and it means it — but its webview can still come to hold a pointer position,
 * and then fires `pointerenter` and `pointerleave` at whatever comes and goes
 * under it, for as long as the page lives. One phantom enter with no leave
 * behind it, and `hovering` stayed true for the rest of the film: the bars never
 * went away once, on the one device where covering the picture matters most.
 * Watched rather than counted it was no better. Parked over the bottom bar, the
 * bar sliding away was a leave, the leave woke the chrome, and the bar was back
 * up before it had finished going — every 6.5 s, in every film, until the app
 * was restarted. So it is `hovered` that both holds the chrome and wakes it.
 */
const hoverable = useMediaQuery('(hover: hover)')
const hovered = computed(() => hovering.value && hoverable.value)
/** A control in the chrome holds keyboard focus — someone is driving with a remote. */
const focused = ref(false)
/**
 * `useTimeoutFn` rather than a bare `setTimeout`, because this one is armed for
 * seconds at a time and the component can go in the middle of them: leaving a
 * film mid-playback left a timer to fire `hideChrome` on a player that had
 * already stopped. It goes with the scope now, which is the only way this stays
 * true as `hideChrome` grows.
 */
const { start: startHide, stop: stopHide } = useTimeoutFn(() => hideChrome(), IDLE_MS, { immediate: false })

/**
 * A mouse click focuses the button it lands on too, and nothing ever takes that
 * focus back — clicks over the video go to mpv's own window, so the webview
 * never sees one — which pinned the bars open for the rest of the film.
 * `:focus-visible` is the browser's own answer to "did a keyboard do this?"; an
 * engine too old for the selector throws, and those are the TV ones, where the
 * answer is yes.
 */
function onFocusIn(e: FocusEvent) {
  try {
    focused.value = (e.target as HTMLElement).matches(':focus-visible')
  }
  catch {
    focused.value = true
  }
}

/** mpv can only see the cursor where no bar is cut out of its window. */
function noteVideoHover() {
  hovering.value = false
}

/**
 * A touchscreen still sends the legacy mouse events after a tap — Android's
 * webview fires `mousemove` on the way to `click` — and that arrives at the
 * root just after `tapVideo` has put the bars away, which showed them straight
 * back up. A tap that visibly did nothing. Real pointer movement only.
 */
function onMouseMove() {
  if (!touch.value)
    noteActivity()
}

/**
 * Is the mouse pointer showing? Only ever asked of the native window, where the
 * page cannot answer: an arrow over mpv's own window belongs to that window, no
 * stylesheet reaches it, and mpv will not hide it itself on X11 — its autohide
 * fires only for a window holding the input focus, which an embedded one never
 * has (src-tauri/src/player.rs). Win32 hides its own and answers with a no-op.
 *
 * Tracked rather than pushed every time, because `noteActivity` runs on every
 * mouse move and every poll that sees one — five times a second, for an answer
 * that changes twice a film.
 */
let pointerShown = true

function showPointer(show: boolean) {
  if (!native || show === pointerShown)
    return
  pointerShown = show
  invoke('player_cursor', { visible: show }).catch(() => {})
}

/**
 * Put the chrome away, and let go of whatever it had focused: a hidden button
 * holding focus leaves a remote pressing OK at nothing it can see. Dropping it
 * costs nothing, because OK on the picture brings the bars back with the play
 * button under the cursor again (see `onKey`).
 *
 * The pointer goes with them. Two hours of a film is two hours of an arrow
 * parked in the middle of it otherwise, and `cursor-none` on the root only
 * covers the backends whose picture is the page's own.
 */
function hideChrome() {
  ui.value = false
  showPointer(false)
  const at = document.activeElement as HTMLElement | null
  if (at && rootEl.value?.contains(at))
    at.blur()
}

function noteActivity() {
  ui.value = true
  showPointer(true)
  stopHide()
  // Keep them up while paused, stopped, hovered, or reading a menu — hiding only
  // makes sense mid-playback. Focus does *not* keep them up: on a TV every press
  // leaves something focused, which pinned the bars over the film for good.
  if (started.value && !paused.value && !menu.value && !hovered.value)
    startHide()
}

// Not `focused`: the blur `hideChrome` does would fire this straight back. Not
// `hovering` either, for the same reason on a television — see `hoverable`.
watch([started, paused, menu, hovered], noteActivity)

// The bar appearing is the only notice anyone gives that a scrub may be coming.
// `duration` is in there because it lands a beat after playback starts, and a
// walk that began without it would have had no film to walk over.
watch([ui, started, duration], ([up]) => up ? warm() : cancelThumbs())

/** Stalls flap on a torrent; wait a beat before punching a hole for the notice. */
const stalled = ref(false)
watchDebounced(() => buffering.value && started.value, v => (stalled.value = v), { debounce: 500 })

/**
 * Starved, and nothing is on its way: the spinner is never going to end, so say
 * so rather than turning for ever. It takes both halves — the page can only see
 * that the swarm is quiet, which a finished film and a full buffer window are
 * too, and this side can only see that playback is waiting, which it also does
 * on a slow swarm that is still feeding it.
 */
const starving = computed(() => !!props.quiet && stalled.value && !paused.value)

/**
 * …and it has stayed that way for longer than the page takes to notice
 * otherwise. `quiet` is 45 s of no bytes, which a film **paused** over a full
 * stream window also is — so pressing play on one raised this for the two
 * seconds the stats poll takes to report the swarm feeding again, and a film
 * that was filling perfectly well announced itself dead.
 *
 * Only the rise waits. The fall is immediate, or the notice would outlive the
 * problem it names by the same three seconds.
 */
const stuck = ref(false)
watchDebounced(starving, v => (stuck.value = v), { debounce: 3000 })
watch(starving, on => on || (stuck.value = false))

/**
 * Seconds the end-of-playback screen waits before rolling into the next
 * episode. Short enough not to be a pause, long enough to catch and stop.
 */
const AUTO_NEXT = 10

const countdown = ref(0)
// Resolved here rather than calling `navigateTo` from the timer: that one wants
// a Nuxt instance, and a timer callback has none.
const router = useRouter()

const { pause: pauseCountdown, resume: resumeCountdown } = useIntervalFn(() => {
  if (--countdown.value > 0)
    return
  stopCountdown()
  // `replace`, like the button below: rolling into the next episode is carrying
  // on with the same thing, and a push would leave Back pointing at the episode
  // you just sat through instead of out of the player.
  const to = props.next?.to
  if (to)
    router.replace(to)
}, 1000, { immediate: false })

function stopCountdown() {
  pauseCountdown()
  countdown.value = 0
}

// The one thing anyone wants after an episode, and the one thing a remote
// shouldn't have to ask for. Only ever runs on the ended screen, so "Play
// again" (which clears `ended`) and Cancel both stop it.
watch([ended, () => props.next?.to], ([done, to]) => {
  stopCountdown()
  if (!done || !to)
    return
  countdown.value = AUTO_NEXT
  resumeCountdown()
})

const centre = computed(() => {
  if (errorMsg.value)
    return 'error'
  if (ended.value)
    return 'ended'
  if (busy.value)
    return 'loading'
  // Before `stalled`, which is the same spinner saying "any moment now".
  if (stuck.value)
    return 'stuck'
  return stalled.value && !paused.value ? 'stalled' : ''
})

// ---------------------------------------------------------------------------
// Keyboard shortcuts (ignored while typing in a field).
// ---------------------------------------------------------------------------
function isTypingTarget(t: HTMLElement | null) {
  if (!t)
    return false
  if (t.isContentEditable)
    return true
  return t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.tagName === 'INPUT'
}

function nudgeVolume(delta: number) {
  setVolume(Math.max(0, Math.min(100, volume.value + delta)))
  osd($t('Volume {level}%', { level: volume.value }))
}

/** mpv reports speed as a float, so match the closest preset rather than ===. */
function speedStep(delta: number) {
  const at = SPEEDS.findIndex(s => Math.abs(s - speed.value) < 0.01)
  const next = (at < 0 ? SPEEDS.indexOf(1) : at) + delta
  return SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, next))] ?? 1
}

/** What each shortcut does; which key does it is the user's (utils/keys.ts). */
const ACTIONS: Record<KeyAction, () => void> = {
  play: togglePlay,
  // OK on a remote, with nothing focused for the browser to click: bring the
  // chrome up and put the cursor on play, rather than toggling something the
  // screen gives no sign of. A second press then pauses.
  controls: () => focusChrome(),
  back: () => seekBy(-5),
  forward: () => seekBy(5),
  backMore: () => seekBy(-10),
  forwardMore: () => seekBy(10),
  volumeUp: () => nudgeVolume(5),
  volumeDown: () => nudgeVolume(-5),
  mute: toggleMute,
  fullscreen: toggleFullscreen,
  subs: toggleSubs,
  subsMenu: () => openMenu('subs'),
  subDelayBack: () => nudgeDelay(-0.1),
  subDelayForward: () => nudgeDelay(0.1),
  subDelayReset: () => nudgeDelay(-subDelay.value),
  audioDelayBack: () => native && setAudioDelay(audioDelay.value - 0.05),
  audioDelayForward: () => native && setAudioDelay(audioDelay.value + 0.05),
  prevChapter: () => toChapter(-1),
  nextChapter: () => toChapter(1),
  frameBack: () => stepFrame('frame-back-step'),
  frameForward: () => stepFrame('frame-step'),
  fill: toggleFill,
  slower: () => setSpeed(speedStep(-1)),
  faster: () => setSpeed(speedStep(1)),
  start: () => seekTo(0),
  end: () => seekTo(Math.max(0, duration.value - 5)),
}
const keyed = computed(() => keysByChord(settings.keys))

/**
 * Where a remote picks up: the chrome comes back and the cursor lands on play,
 * whether it got here by pressing OK on the picture or down out of it.
 */
function focusChrome() {
  noteActivity()
  nextTick(() => playBtn.value?.focus())
}

/**
 * Up and down on a television's remote change the channel, as they do on the
 * television itself — plenty of remotes have no channel keys. OK is what brings
 * the bar up, and from there the arrows are the bar's again. The chapter keys
 * do it everywhere, a channel having no chapters.
 */
function zapFor(e: KeyboardEvent) {
  if (!zappable.value || menu.value)
    return 0
  if (tv && !focused.value && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))
    return e.key === 'ArrowUp' ? 1 : -1
  const action = keyed.value[chord(e)]
  return action === 'nextChapter' ? 1 : action === 'prevChapter' ? -1 : 0
}

function onKey(e: KeyboardEvent) {
  if (isTypingTarget(e.target as HTMLElement | null))
    return

  // Captured before the page's own Escape handler, so a menu closes instead of
  // the whole player. preventDefault is what tells Android's back key that the
  // press was used up here (see plugins/dpad.client.ts).
  if (e.key === 'Escape' && menu.value) {
    e.preventDefault()
    e.stopPropagation()
    closeMenu()
    return
  }

  // Before the check for a picture below: a channel that won't open is the one
  // most worth stepping past, and a playlist is full of them. And without the
  // bars, whose title is still the channel being left.
  const by = zapFor(e)
  if (by) {
    e.preventDefault()
    zap(by)
    return
  }

  // Whatever has focus: these keys mean one thing only.
  const media = MEDIA_KEYS[e.key]
  if (media) {
    e.preventDefault()
    media()
    return
  }

  // Read before `noteActivity` puts the chrome up.
  const bare = !ui.value
  noteActivity()
  if (!started.value)
    return

  // Remote control. Once a control has focus, the keys it would use are its
  // own: the browser clicks it on Enter or space, and the d-pad plugin does the
  // moving. The letter shortcuts below still work either way.
  if (focused.value && (e.key.startsWith('Arrow') || e.key === 'Enter' || e.key === ' ')) {
    // Except up, which hands the screen back to the film; the bar then hides on
    // its own. Inside a menu up is just the row above, so leave that alone.
    if (e.key === 'ArrowUp' && !menu.value) {
      e.preventDefault()
      ;(document.activeElement as HTMLElement | null)?.blur()
    }
    return
  }

  // Down out of the picture is how a remote reaches the bar in the first place.
  // Only there: a keyboard reaches it with Enter, and has down for the volume.
  if (e.key === 'ArrowDown' && onAndroid()) {
    e.preventDefault()
    focusChrome()
    return
  }

  // 0–9 jump to that tenth of the file.
  const digit = /^\d$/.test(e.key) && duration.value
    ? () => seekTo(duration.value * (Number(e.key) / 10))
    : null
  const action = keyed.value[chord(e)]
  // With a skip offered over the bare picture, OK presses it — the button a
  // television would have focused, and the one thing on screen to press.
  if (action === 'controls' && bare && skip.value) {
    e.preventDefault()
    return skipPart()
  }
  const run = action ? ACTIONS[action] : digit
  if (!run)
    return
  e.preventDefault()
  run()
}

// ---------------------------------------------------------------------------
// Mouse on the picture
//
// The video is a native window sitting above the webview, so a click or a wheel
// notch over it is never a DOM event here. Where mpv can answer them it does
// (see `startPlayer`); where it can't — Windows, where its embedded window is
// created disabled — the Rust side reads them off its own window and reports
// them, and these are what arrive.
//
// Clicking the picture toggles playback, which is what YouTube, Netflix, Plex
// and Windows' own player all do; the click that brings the app back from
// another window is filtered out in Rust, so returning to a film doesn't pause
// it.
// ---------------------------------------------------------------------------
let nativeMouse: (() => void)[] = []
let mounted = true

function onNativeClick() {
  noteActivity()
  // Clicking off an open menu dismisses it rather than pausing, the same as
  // clicking outside any other popup.
  if (menu.value)
    menu.value = ''
  else if (started.value)
    togglePlay()
}

// ---------------------------------------------------------------------------
// Touch gestures on the picture
//
// What every player on a phone does: one tap works the chrome, two taps on a
// side seek that way, two taps in the middle pause. The single tap acts
// immediately rather than waiting to find out whether a second one is coming —
// holding the most-used gesture for 300ms to spare an occasional blink of the
// bars is the wrong trade, and it is the same call YouTube makes.
// ---------------------------------------------------------------------------

/** How far a double tap jumps. */
const TAP_SEEK = 10
/** Two taps further apart than this are two separate taps. */
const DOUBLE_TAP_MS = 300

/** Which side to flash an arrow on, so a seek is visibly a seek. */
const seekFlash = ref<'back' | 'forward' | ''>('')
let lastTap = 0
const { start: startFlash } = useTimeoutFn(() => (seekFlash.value = ''), 500, { immediate: false })

function flashSeek(side: 'back' | 'forward') {
  seekFlash.value = side
  startFlash()
}

/** Show the bars, or put them away — what a bare tap does. */
function toggleChrome() {
  if (ui.value) {
    hideChrome()
    stopHide()
  }
  else {
    noteActivity()
    settle()
  }
}

/**
 * The centre transport comes up under the finger that called it. The bars go
 * up on `pointerdown`, and a touch aims its click only once the tap is over —
 * at the play button by then sitting under it — so the tap that brought the
 * controls up paused the film as well. Measured on a phone. Deaf for as long
 * as a tap lasts, which is also a double tap's window: its second tap falls
 * through to the picture and is read there.
 */
const settling = ref(false)
const { start: unsettle } = useTimeoutFn(() => (settling.value = false), DOUBLE_TAP_MS + 100, { immediate: false })

function settle() {
  settling.value = true
  unsettle()
}

/**
 * The same press, where the picture is a DOM element rather than a window over
 * one. A mouse gets the click-to-pause every desktop player has; a finger gets
 * the gestures above.
 *
 * `.stop` in the template matters: the root's own `pointerdown` would otherwise
 * show the bars first, and `toggleChrome` would read that as "already up" and
 * hide them again — a tap that did nothing at all.
 */
function tapVideo(e: PointerEvent) {
  if (menu.value) {
    menu.value = ''
    return
  }
  if (e.pointerType === 'mouse' && !touch.value)
    return onNativeClick()

  const now = Date.now()
  // Zeroed on the second tap, so three taps are a double and then a single
  // rather than two overlapping doubles.
  const double = now - lastTap < DOUBLE_TAP_MS
  lastTap = double ? 0 : now

  if (!double)
    return toggleChrome()

  if (!started.value)
    return

  // Which third of the picture was hit. The middle stays neutral so a tap aimed
  // at the centre of the frame never scrubs it by accident.
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const at = box.width ? (e.clientX - box.left) / box.width : 0.5
  if (at < 0.35) {
    seekBy(-TAP_SEEK)
    flashSeek('back')
  }
  else if (at > 0.65) {
    seekBy(TAP_SEEK)
    flashSeek('forward')
  }
  else {
    togglePlay()
  }
}

function onNativeWheel(notches: number) {
  noteActivity()
  if (started.value)
    nudgeVolume(notches * 5)
}

let offMedia: (() => void) | null = null

async function listenToMediaControls() {
  try {
    const off = await listen<MediaCommand>('media://command', e => onMediaCommand(e.payload))
    if (mounted)
      offMedia = off
    else
      off()
  }
  catch {
    // Not running under Tauri — no desktop to have media controls.
  }
}

async function listenToNativeMouse() {
  // Nothing in front of the page, so the picture's own pointer events already
  // arrive in the DOM — see `tapVideo`.
  if (!overlay)
    return
  try {
    const off = await Promise.all([
      listen('player:click', onNativeClick),
      listen<number>('player:wheel', e => onNativeWheel(e.payload)),
    ])
    // Registration is a round trip to the backend, so the player may already
    // have been torn down by the time it lands.
    if (mounted)
      nativeMouse = off
    else
      off.forEach(f => f())
  }
  catch {
    // Not running under Tauri (plain `bun dev`) — there is no native surface.
  }
}

watch(() => props.src, src => {
  dropThumbs() // a different file, and the buckets meant seconds into the old one
  ownSubs.value = []
  if (src)
    restart()
  else
    stopPlayer()
})

/**
 * ExoPlayer and macOS's mpv both paint below the webview, so while a film is up
 * the page has to stop painting over it — the whole chain from <html> down to
 * the box, which is why this is a class on the document and not something
 * scoped to this component. Every other screen keeps its own background.
 */
watch(() => behind && started.value, on => {
  document.documentElement.classList.toggle('ventic-video', on)
})

// Capture phase, so the keys a focused control would otherwise swallow whole
// reach the player first. `useEventListener` rather than a pair in the mount
// hooks: it goes with the scope, like the timers above.
useEventListener(window, 'keydown', onKey, true)

onMounted(() => {
  // Ahead of the first geometry push rather than alongside it, so the window
  // mpv opens is already the right size at any scale but 100%.
  if (native)
    surface.readScale()
  if (exo)
    startClock()
  else
    rafId = requestAnimationFrame(frame)
  listenToNativeMouse()
  listenToMediaControls()
  holdMediaKeys(true) // Android's: see MainActivity, which hands them to `MEDIA_KEYS`
  if (props.fullscreen)
    setWindowFullscreen(true)
  startPlayer()
})

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId)
  stopClock()
  document.documentElement.classList.remove('ventic-video')
  mounted = false
  nativeMouse.forEach(off => off())
  offMedia?.()
  holdMediaKeys(false)
  stopPoll()
  saveProgress()
  // The frame cache gives its blobs back on its own (`onScopeDispose`).
  if (windowFullscreen.value)
    setWindowFullscreen(false)
  // The watcher above dies with the component, so the last thing it asked for
  // has to be given back by hand — otherwise the screen never sleeps again.
  invoke('keep_awake', { on: false }).catch(() => {})
  // Off the bus, so no widget offers to pause a film that has gone.
  invoke('media_session', { now: null }).catch(() => {})
  if (native)
    invoke('player_stop').catch(() => {})
  else
    engine?.stop()
})

/**
 * The clock the bottom bar draws: held still while the bar is hidden, and moved
 * only as far as anyone can see while it isn't.
 *
 * `position` moves many times a second, and everything in the bar read it — so
 * the bar re-rendered at the full frame rate for the whole film, both sliders
 * and every tooltip with it, while nobody could see it. Hidden, this reads
 * nothing but `ui` and hands back what it last showed, so the ticking clock is
 * no dependency of the bar at all. Held rather than zeroed, so the bar sliding
 * away still says where it was. The cues read `position` themselves.
 *
 * Showing, it steps by a four-thousandth of the film, which is under a pixel of
 * any seek bar: once a second for a film, four times for a sitcom. Whole
 * fractions of a second, so the figures beside the bar still turn on time.
 */
const clock = computed<number>(held => {
  if (!ui.value && held != null)
    return held
  const steps = Math.min(60, Math.max(1, Math.ceil(4000 / (duration.value || Infinity))))
  return Math.floor(position.value * steps) / steps
})

const remaining = computed(() => duration.value ? `-${playtime((duration.value - clock.value) / speed.value)}` : '')

/**
 * The codec of the picture on screen, by mpv's name for it — so a cast can be
 * turned away by a device with no decoder for it (see `cannotDecode` in
 * utils/cast) instead of playing there as sound over black. Only mpv lists its
 * video track; elsewhere this is '' and the other device is simply not asked.
 */
const videoCodec = computed(() => tracks.value.find(t => t.type === 'video' && t.selected)?.codec ?? '')

/**
 * `position` is for the one caller that can't wait for the library: casting
 * (see pages/watch.vue). The stored resume point is written on a pause and on
 * the way out, and `resumeAt` discards anything under a minute besides — both
 * right for picking a film back up, both wrong for handing one over, where the
 * answer is simply the second on screen.
 *
 * One call, because a second `defineExpose` replaces this one rather than
 * adding to it.
 */
defineExpose({ osd, position: readonly(position), duration: readonly(duration), videoCodec, castSubtitle })
</script>

<template>
  <div
    ref="rootEl"
    data-video-hole
    class="relative h-full w-full overflow-hidden bg-black text-white"
    :class="{ 'cursor-none': !ui }"
    @mousemove="onMouseMove"
    @pointerdown="noteActivity"
    @focusin="onFocusIn"
    @focusout="focused = false"
  >
    <!-- The rectangle mpv paints into. Everything below is punched out of it —
         or, with no native window, the box the <video> fills and the bars
         simply stack over. On Android it is a hole in the page: ExoPlayer's
         SurfaceView is behind the whole webview, so the taps land here rather
         than on a picture element that isn't there. -->
    <div ref="boxEl" data-video-hole class="absolute inset-0">
      <!-- playsinline: without it iOS/Android hand the file to the system
           player full screen, taking the controls, the subtitles and the
           watch history with it. -->
      <video
        v-if="!native && !exo"
        ref="videoEl"
        class="h-full w-full bg-black"
        playsinline
        @pointerdown.stop="tapVideo"
      />
      <!-- A picture painted behind the whole webview (ExoPlayer, and mpv on
           macOS) leaves no element under the finger. This is what the taps land
           on instead — transparent, or it would be the thing covering it. -->
      <div v-else-if="behind" class="h-full w-full" @pointerdown.stop="tapVideo" />
    </div>

    <!-- Subtitles, where the page draws them itself. Pinned to `sub-pos` the
         same way mpv reads it: 100 is the bottom of the frame. A television's
         panel runs the height of the picture down its right side, so while it
         is open the line centres in what is left rather than under it. -->
    <div
      v-if="cueShown"
      class="pointer-events-none absolute inset-x-0 px-[6%] text-center leading-tight"
      :style="{ bottom: `${Math.max(0, 104 - subPos)}%`, right: tv && menu ? '26rem' : undefined }"
    >
      <span class="inline-block whitespace-pre-line rounded px-1.5" :style="cueStyle">{{ cueShown }}</span>
    </div>
    <div
      v-if="secondText"
      class="pointer-events-none absolute inset-x-0 px-[6%] text-center leading-tight"
      :style="{ top: `${secondPos + 4}%`, right: tv && menu ? '26rem' : undefined }"
    >
      <span class="inline-block whitespace-pre-line rounded px-1.5" :style="cueStyle">{{ secondText }}</span>
    </div>

    <!-- The same notices mpv would `show-text`, for the backend that can't. -->
    <div
      v-if="osdText"
      class="pointer-events-none absolute left-1/2 rounded-lg bg-black/72 px-3 py-1.5 text-body-medium -translate-x-1/2"
      :style="{ top: `${osdTop}px` }"
    >
      {{ osdText }}
    </div>

    <!-- Double-tap seek, made visible. Only ever on the <video> path, which is
         the only one whose picture is a DOM element the taps can land on, so
         there is no cutout to punch for it. -->
    <transition
      enter-active-class="transition-opacity duration-100"
      leave-active-class="transition-opacity duration-300"
      enter-from-class="opacity-0"
      leave-to-class="opacity-0"
    >
      <div
        v-if="seekFlash"
        class="pointer-events-none absolute top-1/2 flex flex-col items-center gap-1 rounded-full bg-black/55 px-5 py-4 -translate-y-1/2"
        :class="seekFlash === 'back' ? 'left-[8%]' : 'right-[8%]'"
      >
        <v-icon :icon="seekFlash === 'back' ? mdiRewind10 : mdiFastForward10" size="34" />
        <span class="text-label-medium tabular-nums">{{ TAP_SEEK }}s</span>
      </div>
    </transition>

    <transition
      :enter-active-class="SLIDE"
      :leave-active-class="SLIDE"
      enter-from-class="-translate-y-full"
      leave-to-class="-translate-y-full"
    >
      <header
        v-show="ui"
        data-cut
        class="absolute inset-x-0 top-0 h-14 flex items-center gap-2 border-b px-3"
        :class="SURFACE"
        @pointerenter="hovering = true"
        @pointerleave="hovering = false"
      >
        <slot name="start" />
        <div class="min-w-0 flex-1">
          <slot name="info" />
        </div>
      </header>
    </transition>

    <!-- The transport, dead centre, up with the rest of the chrome: where a
         d-pad lands (see `focusChrome`) and where a thumb already is, so a tap
         in the middle of the picture with the bars up pauses rather than doing
         nothing. Hidden behind the centre notices below, which own the same
         patch of screen.

         Only on a touchscreen, where a thumb is already resting here — see
         `barTransport` for why everything else keeps it in the bottom bar. No
         transition for the same reason the bars slide rather than fade: there
         is nothing behind this to fade against. -->
    <div
      v-if="!barTransport"
      v-show="ui && started && !centre"
      class="absolute left-1/2 top-1/2 flex items-center gap-3 rounded-full border border-white/9 bg-[#0e0f11]/70 px-3 py-3 -translate-x-1/2 -translate-y-1/2"
      :class="settling && 'pointer-events-none'"
      @pointerenter="hovering = true"
      @pointerleave="hovering = false"
    >
      <!-- Two taps on a side still seek a channel, so its buttons can be these. -->
      <button v-if="zappable" :aria-label="$t('Previous channel')" :class="SEEK_BTN" @click="zap(-1)">
        <v-icon :icon="mdiSkipPrevious" size="26" />
      </button>
      <button v-else v-tooltip:top="$t('Back 10s (j)')" :class="SEEK_BTN" :disabled="!started" @click="seekBy(-10)">
        <v-icon :icon="mdiRewind10" size="26" />
      </button>
      <button
        ref="playBtn"
        v-tooltip:top="paused ? $t('Play (space)') : $t('Pause (space)')"
        :class="PLAY_BTN"
        :disabled="!started"
        @click="togglePlay"
      >
        <v-icon :icon="paused ? mdiPlay : mdiPause" size="38" />
      </button>
      <button v-if="zappable" :aria-label="$t('Next channel')" :class="SEEK_BTN" @click="zap(1)">
        <v-icon :icon="mdiSkipNext" size="26" />
      </button>
      <button v-else v-tooltip:top="$t('Forward 10s (l)')" :class="SEEK_BTN" :disabled="!started" @click="seekBy(10)">
        <v-icon :icon="mdiFastForward10" size="26" />
      </button>
    </div>

    <!-- Status, dead centre. A cutout, so it works while mpv is on screen too. -->
    <div
      v-if="centre"
      :key="centre"
      data-cut
      class="absolute left-1/2 top-1/2 w-max flex items-center gap-2.5 border -translate-x-1/2 -translate-y-1/2"
      :class="[
        SURFACE,
        centre === 'stalled'
          ? 'rounded-full px-4 py-2.5 text-body-medium'
          : 'max-w-[min(520px,80%)] flex-col rounded-2xl px-6.5 py-5.5 text-center',
      ]"
    >
      <template v-if="centre === 'error'">
        <v-icon :icon="mdiAlertCircleOutline" size="30" color="error" />
        <div class="text-title-small">
          {{ $t('Playback failed') }}
        </div>
        <div class="max-h-32.5 max-w-full overflow-auto text-body-medium wrap-anywhere opacity-80">
          {{ errorMsg }}
        </div>
        <pre v-if="errorLog" class="max-h-32.5 max-w-full overflow-auto whitespace-pre-wrap text-left text-label-small font-mono opacity-70">{{ errorLog }}</pre>
        <div class="flex flex-wrap justify-center gap-2">
          <button :class="BTN" :disabled="busy" @click="startPlayer">
            <v-icon :icon="mdiReload" size="18" /> {{ $t('Retry') }}
          </button>
          <!-- Retrying the same release is the wrong move for most of what
               lands here — a dead swarm, a torrent with no video in it, a
               release that never sent its details. Offer the other fix too. -->
          <button v-if="pickable" :class="BTN" :disabled="busy" @click="emit('another')">
            <v-icon :icon="mdiSwapHorizontal" size="18" /> {{ $t('Try a different release') }}
          </button>
          <button v-if="zappable" :class="BTN" @click="zap(1)">
            <v-icon :icon="mdiSkipNext" size="18" /> {{ $t('Next channel') }}
          </button>
        </div>
      </template>

      <!-- A dead swarm, which is not a failure the player can retry its way out
           of: the same release would be added back to the same silence. The one
           useful button is the one that plays something else. -->
      <template v-else-if="centre === 'stuck'">
        <v-icon :icon="mdiAlertCircleOutline" size="30" color="warning" />
        <!-- Whose swarm it is decides what anybody can do about it: the release
             a cast is starved of is the sending device's, and so is the screen
             with a button to pick another one on it. -->
        <div class="text-body-medium">
          {{ fromCast
            ? $t('Nothing is arriving on the device this was cast from, because its release has no seeders that will talk to it. Pick a different one over there.')
            : $t('Nothing arrived from the swarm. This release has no seeders that will talk to this device, so try a different one.') }}
        </div>
        <button v-if="pickable" :class="BTN" @click="emit('another')">
          <v-icon :icon="mdiSwapHorizontal" size="18" /> {{ $t('Try a different release') }}
        </button>
        <div v-if="status" class="text-label-small tabular-nums opacity-70">
          {{ status }}
        </div>
      </template>

      <template v-else-if="centre === 'ended'">
        <div class="text-title-small">
          {{ $t('Playback finished') }}
        </div>
        <div class="flex flex-wrap justify-center gap-2">
          <!-- First in the DOM so it is where the d-pad lands, and where Enter
               goes without moving: after an episode, next is what you want. -->
          <nuxt-link v-if="next" replace :class="BTN" :to="next.to">
            <v-icon :icon="mdiSkipNext" size="18" /> {{ next.label }}<span v-if="countdown" class="tabular-nums opacity-70">&nbsp;· {{ countdown }}</span>
          </nuxt-link>
          <button v-if="zappable" :class="BTN" @click="zap(1)">
            <v-icon :icon="mdiSkipNext" size="18" /> {{ $t('Next channel') }}
          </button>
          <button :class="BTN" :disabled="busy" @click="startPlayer">
            <v-icon :icon="mdiReload" size="18" /> {{ $t('Play again') }}
          </button>
          <!-- Stops the clock by leaving, which is the only reason anyone wants
               it stopped: a button that only cancelled a countdown would leave
               you sat on a finished film with nothing to press. -->
          <button :class="BTN" @click="stopCountdown(); emit('exit')">
            <v-icon :icon="mdiExitToApp" size="18" /> {{ $t('Exit') }}
          </button>
        </div>
      </template>

      <template v-else-if="centre === 'loading'">
        <v-progress-circular indeterminate color="primary" size="28" width="3" />
        <div class="text-title-small">
          {{ loading }}
        </div>
        <div v-if="status" class="text-body-small opacity-60">
          {{ status }}
        </div>
      </template>

      <template v-else>
        <v-progress-circular indeterminate color="primary" size="20" width="2" />
        <span>{{ $t('Buffering') }}<template v-if="status"> · {{ status }}</template></span>
      </template>
    </div>

    <!-- Skip the intro or the credits. Up whether or not the chrome is — that
         is the whole point of it — so it is a cutout of its own, and it sits
         above where the bar goes whether or not the bar is there. It used to
         come down into the empty corner, and a mouse setting off towards it
         brought the bar up and the button with it: the click landed on the
         zoom button that took its place. Not under an open panel, which holds
         the same corner. Touching it doesn't put the bars up — not on the
         press, and not as a hover either, which a finger is too at the start
         of a tap. -->
    <button
      v-if="skip && started && !centre && !menu"
      data-cut
      class="absolute right-4 flex items-center gap-2 border rounded-full px-4 py-2.5 text-label-large"
      :class="SURFACE"
      :style="{ bottom: `${barHeight + 16}px` }"
      @pointerdown.stop
      @click="skipPart"
      @pointerenter="hovering = $event.pointerType === 'mouse'"
      @pointerleave="hovering = false"
    >
      <v-icon :icon="mdiSkipForward" size="20" /> {{ skip.label }}
    </button>

    <transition
      :enter-active-class="SLIDE"
      :leave-active-class="SLIDE"
      enter-from-class="translate-y-[115%]"
      leave-to-class="translate-y-[115%]"
    >
      <!-- bottom: the bottom bar plus a 12px gap. Bound rather than a class
           because `subPos` measures the subtitles against it.

           On a television it runs the whole height of the frame instead of
           being a popup in the corner: the subtitle menu is far taller than
           the space above the bar once a film has tracks and settings under
           them, and a
           remote had no way to reach the bottom of it — the press past the last
           row left for the bottom bar rather than scrolling. `data-dpad-scope`
           is the other half of that (see plugins/dpad.client.ts); Back closes
           the panel, as it closes any dialog. -->
      <section
        v-if="menu"
        ref="menuEl"
        data-cut
        data-dpad-scope
        class="absolute flex flex-col overflow-hidden border rounded-xl"
        :class="[
          SURFACE,
          // On a television it covers the title bar's figures, so it reaches as
          // far right as they do. The narrowest phones are no wider than it is.
          tv ? 'right-3 top-4 w-100' : 'right-4 w-90 max-w-[calc(100%-2rem)]',
        ]"
        :style="{
          bottom: `${menuBottom}px`,
          // A phone held sideways is 395px tall with two bars in it, so a
          // fraction of the height was a menu three rows tall. Take whatever
          // is between the two bars instead, up to a popup's worth — the top
          // one is the same translucent surface, so growing over it makes both
          // unreadable rather than making this one taller.
          maxHeight: tv ? undefined : `min(28rem, calc(100% - ${menuBottom + 64}px))`,
        }"
        @pointerenter="hovering = true"
        @pointerleave="hovering = false"
      >
        <!-- The cross is a pointer's: a remote has Back. As a d-pad stop it sat
             level with the right-hand column below and took every press up
             from there, so the tabs were reachable from half the panel. -->
        <header class="flex items-center justify-between border-b border-white/9 py-2 pl-3.5 pr-2 text-title-small">
          <span>{{ menuTitle }}</span>
          <button v-tooltip:top="$t('Close')" tabindex="-1" class="!h-7 !min-w-7" :class="ICO" @click="closeMenu">
            <v-icon :icon="mdiClose" size="16" />
          </button>
        </header>

        <!-- The subtitle panel is three tabs, and opens on the one it is opened
             for: choosing. Plain buttons, for the reason settings-segment gives;
             only the open one is a stop — see `onTabKey`. That one is filled in
             the accent, which is also the colour of the d-pad's ring, so the
             ring is drawn outside the tab rather than inset into it, where it
             would vanish into the fill. -->
        <div
          v-if="menu === 'subs'"
          role="tablist"
          class="mx-1.5 mt-1.5 flex shrink-0 gap-1 rounded-full bg-white/6 p-1"
          @keydown="onTabKey"
        >
          <button
            v-for="t in SUB_TABS"
            :key="t.value"
            role="tab"
            :aria-selected="subTab === t.value"
            :tabindex="subTab === t.value ? 0 : -1"
            class="min-w-0 flex-1 border-0 rounded-full px-2 text-label-large leading-tight transition-colors duration-120 focus:!outline-offset-2"
            :class="[
              big ? 'py-2.5' : 'py-1.5',
              subTab === t.value ? 'bg-primary text-on-primary font-medium' : 'bg-transparent text-white/70 hover:bg-white/9 hover:text-white',
            ]"
            @click="subTab = t.value"
          >
            {{ t.title() }}
          </button>
        </div>

        <!-- Keyed by panel, so each opens at its own top. The subtitle tabs are
             not keyed: each is built on its first visit and then only hidden
             (`pane`, `built`). -->
        <div :key="menu" data-menu-list class="overflow-y-auto p-1.5">
          <template v-if="menu === 'speed'">
            <button v-for="v in SPEEDS" :key="v" :class="[MENU_ROW, speed === v && 'text-primary']" @click="setSpeed(v)">
              <span>{{ v === 1 ? $t('Normal') : `${v}×` }}</span>
              <v-icon v-if="speed === v" :icon="mdiCheck" size="16" />
            </button>
          </template>

          <template v-else-if="menu === 'sleep'">
            <button :class="[MENU_ROW, sleep === null && 'text-primary']" @click="setSleep(null)">
              <span>{{ $t('Off') }}</span>
              <v-icon v-if="sleep === null" :icon="mdiCheck" size="16" />
            </button>
            <button v-for="m in SLEEP_MINUTES" :key="m" :class="MENU_ROW" @click="sleepIn(m)">
              {{ $t('{count} min', { count: m }) }}
            </button>
            <!-- A channel has no end to wait for. -->
            <button v-if="!live" :class="[MENU_ROW, sleep === 'end' && 'text-primary']" @click="setSleep('end')">
              <span>{{ $t('When this ends') }}</span>
              <v-icon v-if="sleep === 'end'" :icon="mdiCheck" size="16" />
            </button>
            <p :class="NOTE">
              {{ typeof sleep === 'number' ? $t('Stopping in {time}.', { time: sleepText }) : $t('Saves your place and closes the film, so the screen can sleep too.') }}
            </p>
          </template>

          <template v-else-if="menu === 'audio'">
            <button
              v-for="t in audioTracks"
              :key="t.id"
              :class="[MENU_ROW, aid === t.id && 'text-primary']"
              @click="setAudio(t)"
            >
              <span class="flex min-w-0 items-center gap-3">
                <lang-flag :code="t.lang" />
                <span class="truncate">{{ trackLabel(t) }}</span>
              </span>
              <v-icon v-if="aid === t.id" class="shrink-0" :icon="mdiCheck" size="16" />
            </button>
            <p v-if="!audioTracks.length" :class="NOTE">
              {{ $t('This file has one audio track.') }}
            </p>

            <!-- The same two settings the Audio page holds, where they can be
                 heard: a mix is only ever wrong about its dialogue while it is
                 playing. Rows rather than the page's segment — a remote is the
                 input here, and a row with a tick is what every other list in
                 this panel already is. -->
            <p :class="MENU_GROUP">
              {{ $t('Evening out the volume') }}
            </p>
            <button
              v-for="l in LEVELLERS"
              :key="l.value"
              :class="[MENU_ROW, audio.normalize === l.value && 'text-primary']"
              @click="setLevel(l.value)"
            >
              <span>{{ l.title() }}</span>
              <v-icon v-if="audio.normalize === l.value" :icon="mdiCheck" size="16" />
            </button>

            <p :class="MENU_GROUP">
              {{ $t('Dialogue') }}
            </p>
            <div :class="STEP_ROW">
              <span class="text-label-large opacity-70">{{ $t('Boost') }}</span>
              <settings-stepper v-model="boost" :min="0" :max="MAX_DIALOGUE" :format="() => boostText" />
            </div>
            <!-- mpv's alone, and this file's alone: a fresh one starts in step. -->
            <template v-if="native">
              <p :class="MENU_GROUP">
                {{ $t('Sync') }}
              </p>
              <div :class="STEP_ROW">
                <span class="text-label-large opacity-70">{{ $t('Delay') }}</span>
                <settings-stepper
                  v-model="audioDelayStep"
                  :min="-10"
                  :max="10"
                  :step="0.05"
                  :format="() => audioDelayText"
                  :less="$t('Earlier (Ctrl+-)')"
                  :more="$t('Later (Ctrl++)')"
                />
              </div>
            </template>
            <!-- Only while this film has an entry of its own: it is both the
                 way back and the only sign that there is anything to go back
                 from. -->
            <button v-if="ownAudio" :class="MENU_ROW" @click="useDefaultAudio">
              <span class="flex items-center gap-2">
                <v-icon :icon="mdiRestore" size="16" /> {{ $t('Use the usual settings') }}
              </span>
            </button>
            <p :class="NOTE">
              {{ $t('Remembered for this title alone. Settings → Audio is what everything else plays with.') }}
            </p>
          </template>

          <template v-else>
            <!-- Settings → Subtitles with the film behind it: the same store, so a
                 change here is the setting, for this film and every one after. -->
            <div v-if="built.has('look')" v-show="pane === 'look'">
              <div v-for="l in LOOK" :key="l.key" :class="STEP_ROW">
                <span class="text-label-large opacity-70">{{ l.title() }}</span>
                <settings-stepper v-model="settings.subs[l.key]" v-bind="SUBTITLE_STEPS[l.key]" :format="l.format" />
              </div>
              <div :class="STEP_ROW">
                <span class="text-label-large opacity-70">{{ $t('Font') }}</span>
                <settings-stepper v-model="font" :min="0" :max="SUBTITLE_FONTS.length - 1" :format="() => settings.subs.font" />
              </div>
              <!-- The presets alone: the page's colour picker is a popup, and a
                 popup is an overlay this panel's cutout can't follow. -->
              <div :class="STEP_ROW">
                <span class="text-label-large opacity-70">{{ $t('Colour') }}</span>
                <div class="flex gap-2">
                  <button
                    v-for="c in SUBTITLE_COLOURS"
                    :key="c"
                    class="border border-white/20 rounded-full"
                    :class="[
                      big ? 'size-9' : 'size-7',
                      settings.subs.color.toLowerCase() === c && 'ring-2 ring-white ring-offset-2 ring-offset-[#0e0f11]',
                    ]"
                    :style="{ backgroundColor: c }"
                    :aria-label="c"
                    :aria-pressed="settings.subs.color.toLowerCase() === c"
                    @click="settings.subs.color = c"
                  />
                </div>
              </div>
              <button :class="MENU_ROW" :aria-pressed="settings.subs.bold" @click="settings.subs.bold = !settings.subs.bold">
                <span class="flex items-center gap-2">
                  <v-icon :icon="mdiFormatBold" size="16" /> {{ $t('Bold') }}
                </span>
                <v-icon v-if="settings.subs.bold" :icon="mdiCheck" size="16" />
              </button>
              <button
                :class="MENU_ROW"
                :aria-pressed="settings.subs.hideCaptions"
                @click="settings.subs.hideCaptions = !settings.subs.hideCaptions"
              >
                <span class="flex items-center gap-2">
                  <v-icon :icon="mdiEarHearing" size="16" /> {{ $t('Hide sound descriptions') }}
                </span>
                <v-icon v-if="settings.subs.hideCaptions" :icon="mdiCheck" size="16" />
              </button>
              <p :class="NOTE">
                {{ $t('Drops “(electricity buzzing)” and “MAN:” from subtitles written for the hard of hearing.') }}
              </p>
              <button :class="MENU_ROW" @click="settings.resetSubs()">
                <span class="flex items-center gap-2">
                  <v-icon :icon="mdiRestore" size="16" /> {{ $t('Reset to mpv defaults') }}
                </span>
              </button>
            </div>

            <div v-if="built.has('timing')" v-show="pane === 'timing'">
              <p v-if="!subsOn" :class="NOTE">
                {{ $t('Subtitles off') }}
              </p>
              <template v-else>
                <div :class="STEP_ROW">
                  <span class="text-label-large opacity-70">{{ $t('Delay') }}</span>
                  <settings-stepper
                    v-model="delay"
                    :min="-3600"
                    :max="3600"
                    :step="0.1"
                    :format="() => delayText"
                    :less="$t('Earlier (z)')"
                    :more="$t('Later (Z)')"
                  />
                </div>
                <button
                  class="disabled:pointer-events-none disabled:opacity-40"
                  :class="MENU_ROW"
                  :disabled="!syncable || syncing"
                  @click="autoSync"
                >
                  <span class="flex items-center gap-2">
                    <v-icon :icon="mdiAutoFix" size="16" /> {{ $t('Sync to the audio') }}
                  </span>
                  <v-progress-circular v-if="syncing" indeterminate size="13" width="2" />
                </button>
                <p v-if="syncing" :class="NOTE">
                  {{ syncWide ? $t('Nothing certain in the last twenty minutes. Listening to the whole film…') : $t('Listening to what has played…') }}
                </p>
                <template v-else-if="syncNote">
                  <p :class="NOTE">
                    {{ syncNote }}
                  </p>
                  <button v-if="guess" :class="MENU_ROW" @click="applyFit(guess)">
                    <span class="flex items-center gap-2">
                      <v-icon :icon="mdiAutoFix" size="16" /> {{ $t('Shift by {offset} anyway', { offset: guessText }) }}
                    </span>
                  </button>
                </template>
                <p v-else-if="!native" :class="NOTE">
                  {{ $t('Auto-sync listens to the audio with ffmpeg, which this build can\'t run. Nudge the delay above instead.') }}
                </p>
                <p v-else-if="!syncable" :class="NOTE">
                  {{ $t('Only downloaded subtitles can be synced; the file\'s own tracks already match it.') }}
                </p>
              </template>
            </div>

            <div v-show="pane === 'language'">
              <!-- One list, two lines of subtitles to choose from it for. -->
              <div class="flex gap-1 px-1 pb-1 pt-1.5">
                <button
                  v-for="s in SUB_LINES"
                  :key="s.value"
                  class="min-w-0 flex-1 truncate border border-white/12 rounded-full px-2 text-label-medium transition-colors duration-120"
                  :class="[
                    big ? 'py-2' : 'py-1',
                    subLine === s.value ? 'bg-white/14 text-white' : 'bg-transparent text-white/60 hover:bg-white/9 hover:text-white',
                  ]"
                  :aria-pressed="subLine === s.value"
                  @click="subLine = s.value"
                >
                  {{ s.title() }}
                </button>
              </div>
              <p v-if="subLine === 2" :class="NOTE">
                {{ $t('A second line at the top of the picture, for learning a language or for two people who read different ones.') }}
              </p>
              <button :class="[MENU_ROW, chosen.sid === 'no' && !chosen.url && 'text-primary']" @click="subsOff(subLine)">
                <span class="flex items-center gap-3">
                  <v-icon :icon="mdiCancel" size="22" /> {{ $t('Off') }}
                </span>
                <v-icon v-if="chosen.sid === 'no' && !chosen.url" :icon="mdiCheck" size="16" />
              </button>

              <!-- Not on a television, which has nothing to choose a file with. -->
              <template v-if="!tv">
                <input
                  ref="ownInput"
                  type="file"
                  :accept="exo ? undefined : '.srt,.vtt,.ass,.ssa,.zip'"
                  class="hidden"
                  @change="addOwnSub"
                >
                <button :class="MENU_ROW" @click="ownInput?.click()">
                  <span class="flex items-center gap-3">
                    <v-icon :icon="mdiFolderOpenOutline" size="22" /> {{ $t('Choose a file…') }}
                  </span>
                </button>
                <button
                  v-for="o in ownSubs"
                  :key="o.file.url"
                  :class="[MENU_ROW, chosen.url === o.file.url && 'text-primary']"
                  @click="loadFile(o.file, o.lang, subLine)"
                >
                  <span class="min-w-0 flex flex-1 items-center gap-3">
                    <lang-flag :code="o.lang.code" />
                    <span class="min-w-0">
                      <span class="block truncate">{{ o.lang.name }}</span>
                      <span v-if="o.lang.code" class="block truncate text-label-small opacity-60">{{ o.file.name }}</span>
                    </span>
                  </span>
                  <v-icon v-if="chosen.url === o.file.url" class="shrink-0" :icon="mdiCheck" size="16" />
                </button>
              </template>

              <!-- Only mpv can draw two of the file's own at once. -->
              <template v-if="embedded.length && (subLine === 1 || native)">
                <p :class="MENU_GROUP">
                  {{ $t('In this file') }}
                </p>
                <button
                  v-for="t in embedded"
                  :key="t.id"
                  :class="[MENU_ROW, chosen.sid === t.id && 'text-primary']"
                  @click="useTrack(t, subLine)"
                >
                  <span class="flex min-w-0 items-center gap-3">
                    <lang-flag :code="t.lang" />
                    <span class="truncate">{{ trackLabel(t) }}</span>
                  </span>
                  <v-icon v-if="chosen.sid === t.id" class="shrink-0" :icon="mdiCheck" size="16" />
                </button>
              </template>

              <!-- Shipped inside the torrent, so they need no lookup and no net. -->
              <template v-if="release.length">
                <p :class="MENU_GROUP">
                  {{ $t('In this release') }}
                </p>
                <button
                  v-for="r in release"
                  :key="r.file.url"
                  :class="[MENU_ROW, chosen.url === r.file.url && 'text-primary']"
                  @click="loadFile(r.file, r.lang, subLine)"
                >
                  <span class="min-w-0 flex flex-1 items-center gap-3">
                    <lang-flag :code="r.lang.code" />
                    <span class="min-w-0">
                      <span class="block truncate">{{ r.lang.name }}</span>
                      <!-- The file's own name, since here we actually have one. -->
                      <span class="block truncate text-label-small opacity-60">{{ r.file.name }}</span>
                    </span>
                  </span>
                  <v-icon v-if="chosen.url === r.file.url" class="shrink-0" :icon="mdiCheck" size="16" />
                </button>
              </template>

              <p :class="MENU_GROUP">
                {{ ['OpenSubtitles', settings.subsourceKey && 'SubSource', settings.subdlKey && 'SubDL'].filter(Boolean).join(' · ') }}
              </p>
              <p v-if="subLoading" :class="NOTE">
                {{ $t('Searching…') }}
              </p>
              <p v-else-if="subError" class="text-error !opacity-100" :class="NOTE">
                {{ subError }}
              </p>
              <p v-else-if="unsearchable" :class="NOTE">
                {{ $t('No title or IMDb id for this stream, so nothing to search by.') }}
              </p>
              <p v-else-if="!subLanguages.length" :class="NOTE">
                {{ $t('No subtitles found.') }}
              </p>

              <!-- The name plays the best file; the chevron shows the rest of them. -->
              <template v-for="l in subLanguages" :key="l.name">
                <div class="flex items-center gap-0.5">
                  <button
                    class="min-w-0 flex-1"
                    :class="[MENU_ROW, l.files.some(f => f.url === chosen.url) && 'text-primary']"
                    @click="useLanguage(l, subLine)"
                  >
                    <span class="flex min-w-0 items-center gap-3">
                      <lang-flag :code="l.code" />
                      <span class="truncate">{{ l.name }}</span>
                    </span>
                    <v-progress-circular v-if="probing === l.name" indeterminate size="13" width="2" />
                    <span v-else class="text-label-small opacity-60">{{ l.files.length }}</span>
                  </button>
                  <button
                    v-if="l.files.length > 1"
                    v-tooltip:top="expanded === l.name ? $t('Hide versions') : $t('Show all versions')"
                    class="!h-8 !min-w-8" :class="ICO"
                    @click="expand(l)"
                  >
                    <v-icon :icon="expanded === l.name ? mdiChevronUp : mdiChevronDown" size="16" />
                  </button>
                </div>

                <!-- The listing itself says nothing about a file, so every row
                   here is read out of the downloaded cues: what it runs to, how
                   many lines it has, and whether that is this video at all.
                   Indented to the names above, past the flag. -->
                <template v-if="expanded === l.name">
                  <button
                    v-for="f in variants[l.name] ?? []"
                    :key="f.url"
                    class="pl-11" :class="[MENU_ROW, chosen.url === f.url && 'text-primary']"
                    @click="loadFile(f, l, subLine)"
                  >
                    <span class="min-w-0 flex-1">
                      <span class="block truncate opacity-80">{{ fileLabel(f) }}</span>
                      <!-- What a pick costs, before it is made: one that would spend
                         a download says whose and how many are left, in the
                         warning colour; one that is free, or saved already, says
                         Free. -->
                      <span class="block truncate text-label-small" :class="f.unread ? 'text-warning' : 'opacity-60'">{{ fileNote(f) }}</span>
                      <span v-if="!fits(f)" class="block truncate text-label-small text-error opacity-90">
                        {{ $t('Doesn\'t match this video\'s length') }}
                      </span>
                    </span>
                    <v-chip v-if="f.cues.length" class="shrink-0" color="success" variant="tonal" size="x-small" label>
                      {{ $t('Free') }}
                    </v-chip>
                    <v-icon v-if="chosen.url === f.url" class="shrink-0" :icon="mdiCheck" size="16" />
                  </button>
                  <p v-if="probing === l.name" :class="NOTE">
                    {{ $t('Reading the files…') }}
                  </p>
                </template>
              </template>
            </div>
          </template>
        </div>
      </section>
    </transition>

    <transition
      :enter-active-class="SLIDE"
      :leave-active-class="SLIDE"
      enter-from-class="translate-y-[115%]"
      leave-to-class="translate-y-[115%]"
    >
      <!-- Measured rather than summed (`footerEl`): the panel above it and the
           subtitle lift both read its height, and it has three heights — a
           phone's, a television's, a desktop's — that used to be kept in step
           by hand. Away while the subtitles are being styled (`styling`); the
           panel keeps its place off the last height measured. -->
      <footer
        v-show="ui && !styling"
        ref="footerEl"
        data-cut
        class="absolute inset-x-0 bottom-0 border-t px-4 pb-2 pt-3 sm:px-5"
        :class="SURFACE"
        @pointerenter="hovering = true"
        @pointerleave="hovering = false"
      >
        <!-- Elapsed, the rail, and what is left, on one line — so the row
             under it is only buttons. -->
        <div class="flex items-center gap-3">
          <span v-if="live" class="flex items-center gap-1.5" :class="TIME">
            <i class="size-2 rounded-full bg-error not-italic" />{{ $t('LIVE') }}
          </span>
          <span v-else :class="TIME">{{ playtime(clock) }}</span>
          <player-slider
            class="min-w-0 flex-1"
            :aria-label="$t('Playback position')"
            :model-value="clock"
            :max="duration || 1"
            :buffered="cacheEnd"
            :format="seekLabel"
            :thumb="thumb"
            :approx="approx"
            :step="10"
            :marks="chapterMarks"
            :disabled="!started || !duration"
            @update:model-value="position = $event"
            @scrub="scrubbing = $event"
            @hover="onHover"
            @change="seekTo"
          />
          <span v-if="!live" class="opacity-70" :class="TIME">{{ remaining || playtime(duration) }}</span>
        </div>

        <!-- Three columns with the transport dead centre whatever the sides
             hold: a television has no volume and no fullscreen, a phone has
             neither and keeps its transport on the picture, and play stays
             under the same spot on all of them — which is where a d-pad lands
             (see `focusChrome`). -->
        <div class="mt-1 grid grid-cols-[1fr_auto_1fr] items-center">
          <div class="flex items-center">
            <!-- The slider only unrolls while the group is hovered, so the bar
                 stays quiet the rest of the time. Nothing hovers on a phone or a
                 TV, and both have a volume rocker of their own. -->
            <div v-if="!big" class="group/volume flex items-center">
              <button v-tooltip:top="muted ? $t('Unmute (m)') : $t('Mute (m)')" :class="ICO" :disabled="!started" @click="toggleMute">
                <v-icon :icon="volumeIcon" size="22" />
              </button>
              <player-slider
                class="w-0 flex-none overflow-hidden opacity-0 transition-[width,margin,opacity] duration-160 group-hover/volume:mx-1.5 group-hover/volume:w-19 group-hover/volume:opacity-100"
                :aria-label="$t('Volume {level}%', { level: Math.round(muted ? 0 : volume) })"
                :model-value="muted ? 0 : volume"
                :max="100"
                :disabled="!started"
                @update:model-value="setVolume"
                @scrub="volumeHeld = $event"
              />
            </div>
          </div>

          <div v-if="barTransport" class="flex items-center gap-1 sm:gap-2">
            <button v-if="zappable" v-tooltip:top="$t('Previous channel')" :class="ICO" @click="zap(-1)">
              <v-icon :icon="mdiSkipPrevious" size="24" />
            </button>
            <button v-tooltip:top="$t('Back 10s (j)')" :class="ICO" :disabled="!started" @click="seekBy(-10)">
              <v-icon :icon="mdiRewind10" size="24" />
            </button>
            <button
              ref="playBtn"
              v-tooltip:top="paused ? $t('Play (space)') : $t('Pause (space)')"
              :class="BAR_PLAY"
              :disabled="!started"
              @click="togglePlay"
            >
              <v-icon :icon="paused ? mdiPlay : mdiPause" size="30" />
            </button>
            <button v-tooltip:top="$t('Forward 10s (l)')" :class="ICO" :disabled="!started" @click="seekBy(10)">
              <v-icon :icon="mdiFastForward10" size="24" />
            </button>
            <!-- The next episode, without waiting for this one to end. `replace`
                 for the reason the ended screen's is: Back from there should
                 leave, not walk into a player you skipped out of. -->
            <nuxt-link v-if="next" v-tooltip:top="next.label" replace :class="ICO" :to="next.to">
              <v-icon :icon="mdiSkipNext" size="24" />
            </nuxt-link>
            <button v-if="zappable" v-tooltip:top="$t('Next channel')" :class="ICO" @click="zap(1)">
              <v-icon :icon="mdiSkipNext" size="24" />
            </button>
          </div>
          <div v-else />

          <div class="flex items-center justify-end gap-0.5">
            <button
              v-tooltip:top="$t('Playback speed ([ / ])')"
              class="px-2" :class="[ICO, menu === 'speed' && '!text-primary !opacity-100']"
              :disabled="!started"
              @click="openMenu('speed')"
            >
              <v-icon v-if="speed === 1" :icon="mdiPlaySpeed" size="20" />
              <span v-else class="text-label-large tabular-nums">{{ speed }}×</span>
            </button>
            <button
              v-tooltip:top="$t('Sleep timer')"
              :class="[ICO, (menu === 'sleep' || sleep !== null) && '!text-primary !opacity-100', typeof sleep === 'number' && 'px-2']"
              :disabled="!started"
              @click="openMenu('sleep')"
            >
              <span v-if="typeof sleep === 'number'" class="whitespace-nowrap text-label-large tabular-nums">{{ sleepText }}</span>
              <v-icon v-else :icon="mdiSleep" size="20" />
            </button>
            <!-- Always, now that the panel holds the levelling and the dialogue
                 boost as well: those apply to every film, and a track list was
                 the only thing here that most releases don't have. -->
            <button
              v-tooltip:top="$t('Audio')"
              :class="[ICO, menu === 'audio' && '!text-primary !opacity-100']"
              @click="openMenu('audio')"
            >
              <v-icon :icon="mdiSurroundSound" size="20" />
            </button>
            <button
              v-tooltip:top="$t('Subtitles (s)')"
              :class="[ICO, menu === 'subs' && '!text-primary !opacity-100']"
              :disabled="!started"
              @click="openMenu('subs')"
            >
              <v-icon :icon="subsOn ? mdiSubtitles : mdiSubtitlesOutline" size="22" />
            </button>
            <button
              v-tooltip:top="settings.fill ? $t('Fit to the screen (w)') : $t('Zoom to fill (w)')"
              :class="[ICO, settings.fill && '!text-primary !opacity-100']"
              :aria-pressed="settings.fill"
              :disabled="!started"
              @click="toggleFill"
            >
              <v-icon :icon="mdiCrop" size="22" />
            </button>
            <!-- A television has no window to be one of many, and the player is
                 already the whole screen there: the button can only ever put the
                 system bars back. -->
            <button v-if="!tv" v-tooltip:top="windowFullscreen ? $t('Exit fullscreen (f)') : $t('Fullscreen (f)')" :class="ICO" @click="toggleFullscreen">
              <v-icon :icon="windowFullscreen ? mdiFullscreenExit : mdiFullscreen" size="22" />
            </button>
          </div>
        </div>
      </footer>
    </transition>
  </div>
</template>

<style>
/* ExoPlayer's picture is a SurfaceView behind the whole webview (Player.kt), so
   while a film is up every layer between it and the eye has to be see-through.
   The chain starts at <html>, well above anything this component renders, hence
   a document class rather than scoped styles — and hence `!important`, since
   what it overrides are utility classes on the elements themselves.

   `:has` is what makes it exact: the box marks itself, and every ancestor of it
   is by definition in the way. Naming them instead (#__nuxt, .v-application,
   .v-main, …) would be a guess about someone else's markup that fails as a
   black screen with working controls over it. */
html.ventic-video,
html.ventic-video :has([data-video-hole]),
html.ventic-video [data-video-hole] {
  background: transparent !important;
}
</style>
