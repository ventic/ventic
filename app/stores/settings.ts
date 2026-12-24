import type { AudioChoice, AudioSettings } from '~/utils/audio'
import type { CastTarget } from '~/utils/cast'
import type { KeyOverrides } from '~/utils/keys'
import type { SubtitleStyle } from '~/utils/subtitles'
import type { PlayMode } from '~/utils/torrents'
import {
  mdiAccountCircleOutline,
  mdiAccountMultipleOutline,
  mdiCellphone,
  mdiFolderOutline,
  mdiHeartOutline,
  mdiInformationOutline,
  mdiKeyboardOutline,
  mdiPaletteOutline,
  mdiPowerPlugOutline,
  mdiSubtitlesOutline,
  mdiTranslate,
  mdiTuneVariant,
  mdiWifi,
} from '@mdi/js'
import { StorageSerializers } from '@vueuse/core'
import { DEFAULT_SOURCE } from '~/theme/presets'

export type SectionKey = 'appearance' | 'language' | 'sources' | 'phone' | 'subtitles' | 'audio' | 'keyboard' | 'network' | 'storage' | 'profiles' | 'account' | 'support' | 'about'

/**
 * The sidebar of the settings layout, in the order it lists them. A `value` is
 * also the route the section lives at (`/settings/<value>`), so this table is
 * the whole registry: the sidebar, the heading and the URLs all come off it.
 *
 * `title` is a function because this list is built when the module loads, which
 * is before there is a Nuxt context for `$t` to read a locale from — and
 * because the labels have to change when the language does, which a string
 * baked in at import time never would.
 */
export const SECTIONS: { value: SectionKey, title: () => string, icon: string }[] = [
  { value: 'appearance', title: () => $t('Appearance'), icon: mdiPaletteOutline },
  { value: 'language', title: () => $t('Language'), icon: mdiTranslate },
  { value: 'sources', title: () => $t('Sources'), icon: mdiPowerPlugOutline },
  // Next to Sources because that is what it is mostly used for: the address a
  // source is added by is the one thing a remote cannot type.
  { value: 'phone', title: () => $t('Use your phone'), icon: mdiCellphone },
  { value: 'subtitles', title: () => $t('Subtitles'), icon: mdiSubtitlesOutline },
  { value: 'audio', title: () => $t('Audio'), icon: mdiTuneVariant },
  // A keyboard is a desktop thing: on Android the remote's keys are the d-pad
  // plugin's, and a phone has none worth binding. Decided here rather than in
  // the two lists that draw this table, so neither has to know.
  ...(onAndroid() ? [] : [{ value: 'keyboard' as const, title: () => $t('Keyboard'), icon: mdiKeyboardOutline }]),
  { value: 'network', title: () => $t('Network'), icon: mdiWifi },
  { value: 'storage', title: () => $t('Storage'), icon: mdiFolderOutline },
  { value: 'profiles', title: () => $t('Profiles'), icon: mdiAccountMultipleOutline },
  { value: 'account', title: () => $t('Account'), icon: mdiAccountCircleOutline },
  { value: 'support', title: () => $t('Support'), icon: mdiHeartOutline },
  { value: 'about', title: () => $t('About'), icon: mdiInformationOutline },
]

/**
 * Everything the settings page edits, kept in localStorage — there is no
 * account yet, so "local" is the only place settings can live.
 *
 * Kept in localStorage, like every other preference in the app, rather than
 * tauri-plugin-store. The webview's storage is per-app and survives updates;
 * the day settings have to sync to a backend, this store is the one thing that
 * changes.
 *
 * A matter of taste is the profile's — its key goes through `scoped()` (see
 * utils/profiles): the language, the look, subtitles, audio, shortcuts. What
 * describes the machine stays shared, whoever is holding the remote: sources,
 * the network, storage, casting, the interface scale.
 */
export const useSettingsStore = defineStore('settings', () => {
  /**
   * The UI language, as the bare code the locale list is keyed by: `sl`, not
   * `sl-SI`. Empty means "whatever the app opened in", which is the default
   * locale.
   *
   * This is only where the choice is *remembered* — @nuxtjs/i18n owns the live
   * one. app.vue is what marries the two: it restores this at boot and writes
   * it back whenever the locale changes. The module's own memory is a cookie,
   * which a `tauri://` origin does not reliably keep — and a `ventic.` key
   * travels in a backup, which a cookie also would not.
   */
  const locale = useLocalStorage(scoped('ventic.locale'), '')

  // --- Appearance ---
  const theme = useLocalStorage(scoped('ventic.theme'), 'dark')
  /** The colour the "Your colour" themes are generated from (see theme/palette). */
  const source = useLocalStorage(scoped('ventic.themeSource'), DEFAULT_SOURCE)
  /**
   * Build the palette from whatever is on screen instead, re-reading it every
   * time the art changes. Drives the same two generated themes as `source`
   * does, so it costs no extra palette — see `app.vue`.
   */
  const themeFromArt = useLocalStorage(scoped('ventic.themeFromArt'), false)
  /**
   * Whether a picture of the user's own counts as "what's on screen". Off, only
   * a title's artwork moves the palette and the picture the app rests on leaves
   * the theme's own colours alone — which is the point of choosing a theme and a
   * background that go together.
   */
  const colourFromPicture = useLocalStorage(scoped('ventic.colourFromPicture'), false)
  /** Injected as a plain <style> tag, so it outranks everything in a layer. */
  const customCss = useLocalStorage(scoped('ventic.customCss'), '')
  /** Zoom for the whole interface. 1 = the sizes the app ships with. */
  const uiScale = useLocalStorage('ventic.uiScale', 1)
  /**
   * Drop the effects that cost the most frames — see `.reduce-effects` in
   * assets/css/layers.css for exactly which. Defaults on for a television,
   * which is the hardware that needs it: the set this was measured on took ten
   * d-pad moves at 13fps with these effects and 23 without them.
   * `isTv()` reads a bridge Android installs before the page loads, so it
   * answers correctly the first time the store is built.
   */
  const reduceEffects = useLocalStorage('ventic.reduceEffects', isTv() ?? false)

  // --- Sources ---
  /**
   * Servers to search for something to play. Ships empty and stays empty until
   * the user adds one: the app comes with no sources and suggests none.
   */
  const sources = useLocalStorage<string[]>('ventic.sources', [])

  /**
   * Sources kept in the list but not searched. A list beside `sources` rather
   * than a flag inside it, because an older build — or one restoring a backup —
   * reads `ventic.sources` as plain strings and would search a mangled one.
   */
  const disabledSources = useLocalStorage<string[]>('ventic.disabledSources', [])
  const activeSources = computed(() => sources.value.filter(s => !disabledSources.value.includes(s)))

  /**
   * Quality to try first, '' for whatever streams best. A preference and not a
   * filter — see `setQuality` in utils/torrents, which is where it is enforced.
   */
  const quality = useLocalStorage('ventic.quality', '')

  // --- Live TV ---
  /**
   * M3U playlists to read channels from. A separate list from `sources` because
   * it is a separate thing: a source is a server answering the addon protocol,
   * a playlist is a text file of channels (see utils/iptv). Ships empty and
   * stays empty, for the same reason `sources` does.
   *
   * These carry credentials — an Xtream playlist URL has the account's password
   * in its query string — so the key is in `backup.ts`'s SECRET set and never
   * travels in an export.
   */
  const playlists = useLocalStorage<string[]>('ventic.playlists', [])

  // --- Film data ---
  /**
   * A TMDB read token of the user's own, used instead of the one the build
   * ships with. The bundled token sits in the client bundle where anyone can
   * read it, so it is one complaint away from being revoked — and a revoked
   * token is every installed copy losing artwork, titles and search at once.
   * This is the way back from that without waiting for a release.
   */
  const tmdbKey = useLocalStorage('ventic.tmdbKey', '')

  // --- Network ---
  // MB/s, 0 meaning "work it out" (see `uploadLimit` in utils/torrents).
  const downLimit = useLocalStorage('ventic.downLimit', 0)
  const upLimit = useLocalStorage('ventic.upLimit', 0)

  /** Android only — no other platform can tell a metered network from a free one. */
  const wifiOnly = useLocalStorage('ventic.wifiOnly', false)

  /**
   * Desktop only: does the close button hide the window instead of quitting?
   *
   * The engine lives in this process, so quitting is what stops a download —
   * there is no daemon to leave behind, and closing the window on a film that
   * is still fetching is the thing people actually do. So it is on, and the way
   * back is the tray: Show Ventic, or launching the app again, which forwards
   * to this copy rather than starting a second one. Quit is on that menu too.
   *
   * app.vue is what acts on it. A desktop with no tray at all (no appindicator
   * — a Flatpak runtime, a minimal session) keeps the second way back and the
   * switch, which is why this is a setting and not a rule.
   */
  const closeToTray = useLocalStorage('ventic.closeToTray', true)

  // --- Casting ---
  /**
   * Answer play commands from other Ventics on this network. Off by default and
   * deliberately: it opens a port, and a television nobody asked to be cast to
   * is a television anyone on the Wi-Fi can interrupt.
   */
  const castReceive = useLocalStorage('ventic.castReceive', false)

  /** What this device is listed as by the one casting to it. */
  const castName = useLocalStorage('ventic.castName', '')

  /**
   * Ask a device casting here for the pairing code below.
   *
   * On by default, and a separate switch rather than an empty `castCode`: that
   * key is in `backup.ts`'s SECRET set, so a restored backup arrives with
   * receiving switched on and no code at all — and "no code yet" would then be
   * indistinguishable from "this household doesn't want one", which is the
   * difference between a device that mints itself a code and a device open to
   * everything on the Wi-Fi.
   */
  const castAsk = useLocalStorage('ventic.castAsk', true)

  /**
   * The pairing code this device shows and expects. Minted once and kept, so
   * the phone that has been paired stays paired, and editable so it can be a
   * number somebody actually remembers — `ventic.castCode` is in `backup.ts`'s
   * SECRET set, since a code that travelled in an export would be a code the
   * export's reader can cast with.
   */
  const castCode = useLocalStorage('ventic.castCode', '')

  /**
   * The device this one casts to, remembered with the code that was typed for
   * it so the second cast is one press. Cleared by picking another.
   *
   * ponytail: one device. A second television is a re-scan, which is the same
   * two taps as picking it from a list would have been.
   *
   * The serializer is spelled out because the default is `null`, and that is the
   * one default VueUse cannot read a type from: it falls back to `String(value)`,
   * which stored the device as the literal "[object Object]". It came back as
   * that string, `pick` read an `address` off it and got `undefined`, and the
   * dialog's own `!address.trim()` threw while rendering — so casting worked
   * exactly once per install and then the dialog never opened again.
   */
  const castTarget = useLocalStorage<CastTarget | null>(
    'ventic.castTarget',
    null,
    { serializer: StorageSerializers.object },
  )

  // --- Storage ---
  /** Where torrents are written. '' = the app's own cache folder. */
  const downloadDir = useLocalStorage('ventic.downloadDir', '')

  /**
   * What Play does with a torrent: `auto` downloads the film whole when this
   * device can keep it and streams it through a buffer when it can't, `stream`
   * never keeps one (see `shouldStream`). Auto everywhere, because what it
   * decides follows the drive — a TV box with 2 GB spare streams everything, a
   * laptop downloads, and a USB stick plugged into the box turns it into one.
   */
  const playMode = useLocalStorage<PlayMode>('ventic.playMode', 'auto')

  /**
   * Keep a film that was downloaded whole once it has been watched to the end,
   * seeding it as a kept film does. On is how the app always behaved; off
   * deletes it as the player closes on it. Nothing streamed is kept either way.
   */
  const keepWatched = useLocalStorage('ventic.keepWatched', true)
  /**
   * The next episode comes down while this one plays — see `prefetch` in the
   * downloads store, which holds every reason it might not.
   */
  const fetchNext = useLocalStorage('ventic.fetchNext', true)
  /** A desktop notice on the day an episode of a followed show comes out — see the calendar store. */
  const airNotify = useLocalStorage(scoped('ventic.airNotify'), false)

  /**
   * Minutes of a streamed film kept on disk ahead of the picture and behind it
   * (see `bufferWindow`). Ahead rides out a swarm that slows down; behind is a
   * rewind that doesn't have to be fetched again, which on a TV — where the
   * player keeps nothing behind in memory — is every rewind.
   */
  const bufferAhead = useLocalStorage('ventic.bufferAhead', 5)
  const bufferBehind = useLocalStorage('ventic.bufferBehind', 2)

  // --- Subtitles ---
  // mergeDefaults: a build that adds a property must not read `undefined` out
  // of the copy stored by the build before it.
  const subs = useLocalStorage<SubtitleStyle>(scoped('ventic.subStyle'), { ...SUBTITLE_DEFAULTS }, { mergeDefaults: true })

  /**
   * Turn subtitles on by themselves when a film starts, in `subLang`.
   *
   * The pair is one setting in two halves, and the player edits it as much as
   * this page does: picking a language while watching is what the *next* film
   * should open in, and turning subtitles off is how you say "not any more".
   * That was already the behaviour — it lived in `ventic.subLang`, which the
   * player cleared to mean off — this only gives it a name and a switch, so it
   * can be chosen up front instead of discovered.
   */
  const autoSubs = useLocalStorage(scoped('ventic.autoSubs'), true)
  /** ISO 639 code, as the player last chose or the settings page last set. */
  const subLang = useLocalStorage(scoped('ventic.subLang'), '')
  /** The language of the second line, at the top of the picture. Empty for none — see useSecondSubtitle. */
  const secondSub = useLocalStorage(scoped('ventic.secondSub'), '')
  /**
   * API keys of the user's own, which are what turn SubDL and SubSource on —
   * see `searchSubdl`, `searchSubSource`. The household's rather than a
   * profile's, like `tmdbKey`. Kept out of backup files, since a key is a quota
   * with somebody's name on it, but carried by the sync, which only ever writes
   * to the user's own drive — set once, on whichever screen has a keyboard
   * (see `SYNCED` in utils/backup.ts).
   */
  const subdlKey = useLocalStorage('ventic.subdlKey', '')
  const subsourceKey = useLocalStorage('ventic.subsourceKey', '')

  // --- Audio ---
  /**
   * Levelling and the dialogue boost — see utils/audio.ts for what each does.
   * mergeDefaults for the same reason the subtitle style has it.
   */
  const audio = useLocalStorage<AudioSettings>(scoped('ventic.audio'), { ...AUDIO_DEFAULTS }, { mergeDefaults: true })

  /**
   * The films that needed something other than the above, by `titleKey` — the
   * player's Audio panel writes these, this page writes the default they fall
   * back to. See `pickAudio` for why the two are separate.
   */
  const audioByTitle = useLocalStorage<Record<string, AudioSettings>>(scoped('ventic.audioByTitle'), {})

  /** What `key` should play with. An empty key (a bare magnet) gets the default. */
  function audioFor(key: string) {
    return pickAudio(audioByTitle.value, key, audio.value)
  }

  function setAudioFor(key: string, next: AudioSettings) {
    audioByTitle.value = rememberAudio(audioByTitle.value, key, next, audio.value)
  }

  /**
   * The audio track the player was last switched to, by `titleKey` — so a
   * series keeps it across episodes. See `chooseAudioTrack`; there is no
   * default to set here, because the film's own language already is one.
   */
  const audioTrack = useLocalStorage<Record<string, AudioChoice>>(scoped('ventic.audioTrack'), {})

  // --- Picture ---
  /**
   * Crop the picture to fill the screen rather than fit inside it — what an
   * ultrawide monitor wants for a 16:9 film and a 16:9 set for a 2.39:1 one.
   * Not per profile: it is a fact about the screen, like `uiScale`.
   */
  const fill = useLocalStorage('ventic.fill', false)

  // --- Keyboard ---
  /** The player shortcuts the user moved, by action — see utils/keys.ts. */
  const keys = useLocalStorage<KeyOverrides>(scoped('ventic.keys'), {})

  function resetSubs() {
    subs.value = { ...SUBTITLE_DEFAULTS }
  }

  return { locale, theme, source, themeFromArt, colourFromPicture, customCss, uiScale, reduceEffects, sources, disabledSources, activeSources, quality, playlists, tmdbKey, downLimit, upLimit, wifiOnly, closeToTray, castReceive, castName, castAsk, castCode, castTarget, downloadDir, playMode, keepWatched, fetchNext, airNotify, bufferAhead, bufferBehind, subs, autoSubs, subLang, secondSub, subdlKey, subsourceKey, audio, audioByTitle, audioFor, setAudioFor, audioTrack, fill, keys, resetSubs }
})
