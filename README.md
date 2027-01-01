<div align="center">
<a name="readme-top"></a>

<img src="public/logo.svg" width="112" alt="Ventic">

# Ventic

<h3>A media library and BitTorrent player for the desktop and Android TV</h3>

Keeps track of what you're watching, and plays torrents in a real mpv window instead of a
browser `<video>` tag, so half-downloaded MKVs, HEVC, AV1 and DTS all just play. Built with
Nuxt and Tauri, and as easy to drive with a TV remote as with a mouse.

<br/>

[![Version][badge-version]][releases] &nbsp;
[![License][badge-license]][license] &nbsp;
[![Tauri][badge-tauri]][tauri] &nbsp;
[![Nuxt][badge-nuxt]][nuxt] &nbsp;
[![Engine][badge-engine]][librqbit] &nbsp;
[![Platforms][badge-platforms]][releases]

<br/>

<a href="https://ko-fi.com/ventictv"><img src="https://storage.ko-fi.com/cdn/kofi3.png?v=6" alt="Support Ventic on Ko-fi" height="41"></a>

<br/>

[Why Ventic](#why-ventic) &middot; [Features](#feature-tour) &middot; [Sources](#sources) &middot;
[Install](#install) &middot; [Build](#build-from-source) &middot; [Architecture](#architecture) &middot;
[FAQ](#faq) &middot; [Contributing](#contributing)

</div>

<br/>

https://github.com/user-attachments/assets/2d0bd58f-c838-43e2-a0ce-e503f9317aa8

<p align="center">
  <sub><b>One minute, end to end</b> &middot; browsing, themes and backgrounds, then a torrent
  playing in the embedded mpv window with the subtitle menu open.</sub>
</p>

> [!IMPORTANT]
> **Ventic hosts no content and indexes no content.** It ships with **no sources**, searches
> nothing on its own, and will not suggest anywhere to look. A source is a URL *you* add (see
> [Sources](#sources)). With none configured, Ventic is a general-purpose torrent client with a
> very good player attached.

<br/>

<details>
<summary><kbd>Table of contents</kbd></summary>

<br/>

- [Why Ventic](#why-ventic)
- [Feature Tour](#feature-tour)
  - [Rooms and views](#rooms-and-views)
  - [The player](#the-player)
  - [Playback and codecs](#playback-and-codecs)
  - [Downloads](#downloads)
  - [Subtitles](#subtitles)
  - [Themes and appearance](#themes-and-appearance)
  - [Built for a remote](#built-for-a-remote)
- [Sources](#sources)
  - [Adding a source by link](#adding-a-source-by-link)
- [Your library](#your-library)
- [Privacy](#privacy)
- [Code signing policy](#code-signing-policy)
- [Install](#install)
  - [Opening it on macOS](#opening-it-on-macos)
- [Configuration](#configuration)
- [Build from source](#build-from-source)
- [Architecture](#architecture)
- [Tests](#tests)
- [FAQ](#faq)
- [Contributing](#contributing)
- [Legal](#legal)
- [Acknowledgements](#acknowledgements)
- [License](#license)

</details>

<br/>

## Why Ventic

Most torrent-backed players are a browser `<video>` tag in a trench coat, and you can tell by
what they fail to play. Ventic embeds mpv itself and keeps your library on your own device.

- **A real mpv window.** On Linux and Windows the Rust side embeds an actual mpv window in the
  page and keeps it glued to a box in the layout. mpv carries its own
  ffmpeg, so HEVC, AV1, 10-bit, E-AC-3, DTS and half-downloaded MKVs play with no codec packs.
- **The engine is in the app.** [librqbit][librqbit] runs in-process, with a full downloads UI
  for picking files, seeding, speed limits and a disk budget.
- **Streaming while it downloads.** Playback starts on the first bytes; already-downloaded
  titles replay with no TMDB lookup, no source search and no peers.
- **One player, three backends.** Where mpv can't be embedded, ExoPlayer (Android) or the
  webview's `<video>` answers the *same* command protocol, so there is one player component and
  one set of controls.
- **Your library stays yours.** History, progress, favourites and the watchlist live in this
  device's storage. There is no Ventic account and no Ventic server: one file carries the lot,
  and sync goes through a WebDAV folder you already have.
- **Usable from the sofa.** Full d-pad navigation, focus-first styling and an Android TV build,
  so a remote reaches everything a mouse does.
- **No sources, ever.** The empty source list is deliberate, not an oversight, and it is the
  reason this project can be published at all.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Feature Tour

<table>
<tr>
<td width="33%" valign="top">

**Browse and track**

Home, Movies, TV, Anime, Search, plus Favourites, Watchlist and History. TMDB metadata
throughout — posters, backdrops, cast, ratings, per-episode watched state and resume points.
Live TV from an M3U playlist or an Xtream login, and a profile per person.

</td>
<td width="33%" valign="top">

**Play anything**

Embedded mpv on the desktop, ExoPlayer on Android, `<video>` everywhere else. Subtitle search
with audio auto-sync, seek-preview thumbnails, audio and subtitle track menus, speed control.

</td>
<td width="33%" valign="top">

**Own the pipes**

An in-process BitTorrent engine with a real downloads page: magnets, `.torrent` files, file
selection, seeding, speed limits, a disk budget that evicts oldest-watched first, a
Wi-Fi-only switch, streaming through a buffer where the disk is small, a VPN kill switch and a
SOCKS5 proxy.

</td>
</tr>
</table>

<table>
<tr>
<td width="50%" align="center">
<img src="docs/media/home.webp" width="100%" alt="Home"><br/>
<sub><b>Home</b> &middot; a featured title, then Continue watching across films and episodes,
then TMDB's lists.</sub>
</td>
<td width="50%" align="center">
<img src="docs/media/detail.webp" width="100%" alt="Title detail page"><br/>
<sub><b>Detail</b> &middot; backdrop, cast, ratings, the trailer, and a Resume button that knows
where you stopped.</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
<img src="docs/media/player.webp" width="100%" alt="Player with the subtitle menu open"><br/>
<sub><b>Player</b> &middot; the release's own subtitle files and OpenSubtitles in one menu, with
appearance and timing a tab away.</sub>
</td>
<td width="50%" align="center">
<img src="docs/media/season.webp" width="100%" alt="A season's episode list"><br/>
<sub><b>Episodes</b> &middot; watched ticks and resume points per episode, and the next one picked
up from Continue watching.</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
<img src="docs/media/downloads.webp" width="100%" alt="Downloads page"><br/>
<sub><b>Downloads</b> &middot; the torrent engine's own UI — live speed and peers, per-file
selection, seeding, speed limits, disk budget.</sub>
</td>
<td width="50%" align="center">
<img src="docs/media/live.webp" width="100%" alt="Live TV channels"><br/>
<sub><b>Live TV</b> &middot; channels from an M3U playlist or an Xtream login, by category, with
favourites first.</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
<img src="docs/media/themes.webp" width="100%" alt="Appearance settings"><br/>
<sub><b>Appearance</b> &middot; a palette generated from any colour, 26 presets,
poster size, app scale and a global CSS box.</sub>
</td>
<td width="50%" align="center">
<img src="docs/media/profiles.webp" width="100%" alt="Profile picker"><br/>
<sub><b>Profiles</b> &middot; a library per person, and a child's profile with a rating ceiling and
a daily watch time behind one PIN.</sub>
</td>
</tr>
</table>

<table>
<tr>
<td width="50%" align="center">
<img src="docs/media/tv-home.webp" width="100%" alt="Ventic on a television"><br/>
<sub><b>On a TV</b> &middot; the same app at ten feet, every screen reachable with the remote's
arrows, OK and Back.</sub>
</td>
<td width="50%" align="center">
<img src="docs/media/tv-phone-setup.webp" width="100%" alt="The phone setup code on a television"><br/>
<sub><b>Your phone is the keyboard</b> &middot; scan the code and type an address on the phone
instead of with the remote.</sub>
</td>
</tr>
</table>

<table>
<tr>
<td width="20%" align="center"><img src="docs/media/phone-home.webp" width="100%" alt="Home on a phone"></td>
<td width="20%" align="center"><img src="docs/media/phone-detail.webp" width="100%" alt="Detail on a phone"></td>
<td width="20%" align="center"><img src="docs/media/phone-downloads.webp" width="100%" alt="Downloads on a phone"></td>
<td width="20%" align="center"><img src="docs/media/phone-live.webp" width="100%" alt="Live TV on a phone"></td>
<td width="20%" align="center"><img src="docs/media/phone-setup-form.webp" width="100%" alt="The setup form the phone opens"></td>
</tr>
<tr>
<td colspan="5" align="center"><sub><b>On a phone</b> &middot; a bar along the bottom instead of a
sidebar, and the same library, player and downloads. The last one is the form a phone opens from
the TV's code.</sub></td>
</tr>
</table>

<sub>Every film and series in these screenshots is in the US public domain or under a Creative
Commons licence: the Blender Foundation's open movies, Pioneer One, and classics whose copyright has
expired or lapsed. The Live TV channels are a made-up demo playlist.</sub>

<br/>

### Rooms and views

| Room | What you get |
| --- | --- |
| **Home** | Continue watching, New episodes of the shows you follow, Trending today, Popular movies and shows, Top rated, In cinemas |
| **Movies** / **TV** / **Anime** | Browse rows with grid or list layout, remembered per session — and an eye toggle that hides what you've already seen |
| **Search** | One box across TMDB; results carry straight through to a source search |
| **Favourites** / **Watchlist** / **History** | The three local lists |
| **Bring your lists** | Under *Settings → Account*: the CSV files IMDb lets you download and the zip Letterboxd does, added to your history, watchlist and favourites at the dates they carry. Nothing to connect; what TMDB isn't sure about is listed for you instead of guessed at. Not on a TV, which has nothing to choose a file with |
| **Calendar** | New and upcoming episodes of every show in your lists or watched lately — out this week, today, tomorrow, later — with a New badge on their cards and, on the desktop, an opt-in notice on air day |
| **Detail** | Backdrop, synopsis, cast, trailer, seasons and episodes with per-episode state, an episode-ratings heatmap of the whole show, a random-episode button, and Download season |
| **People** | An actor's or director's page, with their films and shows to browse on from |
| **Live TV** | Channels from an M3U playlist or an Xtream login, filtered by category and searchable, favourites first. Channel up and down in the player, through the list as you left it: a remote's channel keys or its up and down, PageUp/PageDown, or the buttons |
| **Downloads** | The engine's UI — add, pick files, pause, seed, limit, evict |
| **Profiles** | Who's watching — a library per person, and a child's profile with a rating ceiling and a daily watch time, behind one household PIN |
| **Settings** | Appearance, Language, Sources, Use your phone, Subtitles, Audio, Keyboard, Network, Storage, Profiles, Account, Support, About — with a search box that finds a setting in any of the 72 languages |
| **Phone as keyboard** | Scan the code on the TV and type on your phone instead of with the remote — a source, a playlist, an Xtream login or the folder to sync with. The form is served by the TV itself, needs the code it is showing, and nothing is kept until the TV asks you |

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

### The player

One component, one set of controls, three backends underneath.

| Capability | Detail |
| --- | --- |
| **Backends** | Embedded mpv (Linux, Windows, macOS), ExoPlayer (Android), webview `<video>` (browser) — all answering the same command/property protocol |
| **Start early** | Playback begins on the first bytes; the engine is polled for a real byte before mpv launches, so a fresh torrent never opens a black box |
| **Seek preview** | Frames pulled with ffmpeg and cached, warmed only while the control bar is up |
| **Tracks** | The file's own audio and subtitle tracks, the release's subtitle files, OpenSubtitles, and a subtitle file of your own (SRT, VTT, ASS, or one in a ZIP) — in one menu. Yours is remembered for that film |
| **Subtitle styling** | Font, size, colour, outline, position, applied to mpv and to the page-drawn cues alike, previewing live from Settings |
| **Two languages at once** | A second subtitle line at the top of the picture, for learning a language or for two people who read different ones. Remembered, and it never spends a download by itself |
| **Volume levelling** | Quiet dialogue up, loud scenes down, in four steps — plus a dialogue boost that raises the centre channel of a 5.1 mix and nothing else. Set a default under Settings, or change the film you're watching from the player's Audio panel, which remembers that title alone |
| **Auto-sync** | A file cut for another release is slid onto the audio's silence map (desktop only — it needs ffmpeg, which Windows bundles) |
| **Resume** | Progress recorded as it plays, per episode, and picked back up from the card or the detail page |
| **Chapters** | Marked on the seek bar and named in its bubble, walked with PageUp/PageDown, and a **Skip intro** / **Skip credits** button for chapters named like one (desktop — mpv reads chapters, ExoPlayer doesn't). In an episode's last minute, the next one is a button away everywhere, and OK presses it |
| **Picture and sound** | Zoom to fill for ultrawide screens and letterboxed films, on every backend; audio delay for a release whose sound is out of step (mpv) |
| **Sleep timer** | 15 minutes to two hours, or when this ends: it saves your place and closes the film, so the screen can sleep too |
| **Frame by frame** | <kbd>,</kbd> and <kbd>.</kbd> step one frame back and forward (mpv), and interlaced channels are deinterlaced by themselves |
| **Media keys** | A keyboard's play key, a headset's button and the desktop's media widget drive the player (MPRIS on Linux), and a remote's play/pause, rewind and fast-forward work in the player |
| **Casting** | Hand the film to another Ventic on the same network — it streams from the device that already has it, resuming where you were, so nothing is downloaded twice. Devices are found by sweeping the subnet; acting on a cast needs the pairing code the receiving device shows. LAN only, off until switched on under Settings → Network, and no account or server anywhere in it. A television with no Ventic on it works too where it has a DLNA player: it gets this one film and the subtitles you added, with play, pause and skip from here — what it can decode is up to the set |
| **Fullscreen** | Held for as long as the player is mounted; Android goes landscape and immersive |

The native mpv surface paints *above* the webview, so the controls can't just be stacked over it
in CSS. Every overlay marks itself, its rectangle is measured each frame, and the Rust side
subtracts it from mpv's window with the X Shape extension — the page shows through the holes,
clicks included, while the video window itself never resizes.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

### Playback and codecs

| Platform | Backend | Notes |
| --- | --- | --- |
| Linux | mpv | Needs `mpv` and `ffmpeg` on PATH |
| Windows | mpv | Ships its own `mpv.exe` and `ffmpeg.exe` — nothing to install |
| Android phone / TV | ExoPlayer | The device's own decoders; landscape and immersive while playing |
| macOS | mpv | Ships its own libmpv, linked rather than launched; see below. Seek previews and auto-sync want `brew install ffmpeg` — an .app launched from Finder inherits no shell PATH, so Homebrew's own prefixes are checked directly |
| `bun run dev` in a browser | `<video>` | Which is what makes the mobile player testable without a device |

- **mpv plays everything**, and needs none of the rest of this section.
- **macOS gets there a different way.** The platform embeds no other process's window, and mpv's
  Cocoa output takes no `--wid` — the manual offers it for X11, win32 and Android only. So mpv is
  not a process there: the app links libmpv, asks for `vo=libmpv`, and draws the frames itself
  into an OpenGL view *under* the webview, with the page made see-through down to the video box.
  Same picture in the same place, same controls, same IPC protocol underneath.
- **ExoPlayer plays what the device has, and falls back to FFmpeg for sound when it doesn't.**
  Video is the device's own: HEVC everywhere, AV1 on most TV boxes and newer phones. Audio tries
  the device first — a TV wired to a receiver keeps its Dolby bitstream that way — and when that
  decoder fails, the player rebuilds on a bundled FFmpeg audio decoder and carries on from where
  the sound stopped. It has to: Android reports E-AC-3 as supported on devices whose only decoder
  is the vendor's, that decoder rejects streams FFmpeg decodes without complaint, and a WEB-DL
  usually carries one audio track — so one frame used to end the whole film. AC-3, E-AC-3/DDP,
  DTS, TrueHD, FLAC and ALAC therefore play on any device, in software if it comes to that.
  See `scripts/build/android/ffmpeg.ts` for how that decoder is built.
- **`<video>` is the narrow one.** Chromium is built with Dolby and DTS off whatever the hardware
  can do, so a release carrying one plays as a picture with no sound. **x264 + AAC always plays.**
  It also offers only external subtitles and no audio-track menu, because Chromium's demuxer
  keeps the file's own tracks to itself.
- **Ranking asks the device rather than guessing.** `isAwkward` in `app/utils/torrents.ts` reads a
  release name for the codecs it claims, then puts each to `MediaCodecList` (Android) or
  `MediaSource.isTypeSupported` (a webview). `pickBest` breaks a tie towards what came back, but
  never at the cost of a quality tier — so a TV keeps the Dolby copy it can play, and a phone
  that can't is steered off it.

Failures name the likely cause instead of showing a black rectangle.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

### Downloads

The engine runs inside the app process, which has consequences worth knowing.

| | |
| --- | --- |
| **Adding** | A magnet, a `.torrent` file, or a release picked from a source |
| **Files** | Pick what to fetch inside a torrent; season packs download the one episode |
| **Seeding** | On by default, with upload and download limits |
| **Disk budget** | Oldest-watched evicted first when the cache limit is reached; nothing playing is ever touched |
| **Wi-Fi only** | Pauses background torrents on a metered connection and restarts exactly the ones it paused — never one you paused, never the film being watched |
| **Streaming** | A film the device can't keep plays through a buffer instead: the engine fetches a window around the picture and forgets what has played. *Automatic* (Settings → Storage) does that for whatever doesn't fit the budget, and for everything on a drive as small as a TV box's; *Stream only* keeps nothing |
| **Playback first** | While a film is still arriving, everything else waits; the moment its last byte lands the rest resume, so the next episode is coming down before this one ends |
| **Next episode** | Most of the way through an episode, the next one starts downloading — once this one is on the disk, never under a stream, never on mobile data with Wi-Fi only set — and plays from the disk when you get to it. A whole season is one button on its page |
| **VPN kill switch** | Settings → Network ties the engine to the VPN's interface, so when the tunnel drops there is no route out at all — nothing polls for a leak. Linux and macOS; Android has its own *Block connections without VPN* |
| **SOCKS5 proxy** | Settings → Network sends peers and trackers through a proxy, with or without a login. What a proxy can't carry — the DHT, the peer port, local discovery — is switched off with it, and if the proxy stops answering, torrents stop rather than go round it. Expect fewer peers |
| **Android** | A foreground service keeps the process alive while something is downloading; without it, "the user opened another app" means "the download stopped" |

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

### Subtitles

Files that came inside the torrent are offered first — they're already on disk, already cut to
that release, and work with no network at all. A file of your own can go on from the same menu,
and comes back by itself the next time you play that film. Otherwise the list is put together
from Stremio's public OpenSubtitles addon, which is free, and OpenSubtitles' own catalogue, which
is far larger and allows a household five downloads a day. SubSource and SubDL are asked too if
you add your own key under *Settings → Subtitles*, and so is any source you configured, since one
addon base answers `/subtitles/` and `/stream/` alike. A file that would spend one of the day's
downloads says so before you pick it, and every file read is kept, so going back to a film costs
nothing.

The free listing carries a URL and a language and nothing else — no release name, no
hearing-impaired flag, and it matches on the IMDb id alone, which is why a list of forty files
for one film holds so many that were never cut for the copy you are playing. So the free files
are read: each candidate is downloaded and parsed, and the menu says how long it runs, how many
lines it has and whether it is the captioned cut. One that plainly doesn't cover this video's
runtime — another episode, an extended cut, a different film after a bad title match — sorts last
and says so. Where a provider does name a file, that name is what you see.
The chosen language is remembered for the next episode, and where mpv isn't drawing the cues the
page draws them with the same font, size and colour settings.

Auto-sync slides a mismatched file over the audio's silence map — the trick ffsubsync uses,
minus the FFT — and reports its own confidence rather than silently applying a bad shift.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

### Themes and appearance

**Your colour** builds a whole Material Design 3 palette out of one colour — pick it off the
spectrum slider or the picker, flip dark or light, and every role from `primary-container` to
`on-tertiary-fixed-variant` is derived with Google's own generator
(`@material/material-color-utilities`, the engine behind Material Theme Builder).

There are 26 presets beside it, dark and light — Ventic Dark, Midnight (OLED), Carbon, Monochrome,
Nord, Tokyo Night, Mocha, Dracula, Rosé Pine, Gruvbox, Monokai, Solarized, Ember, Forest, Abyss,
Crimson, Amethyst, Ventic Light, Paper, Latte, Frost, Mint and more: each is that same generated
palette with the surfaces it is recognisable by laid back on top, and every foreground/background
pair's contrast is asserted in `bun run check:theme` rather than eyeballed.

A theme is a preset rather than only a palette: it can carry the background it was drawn for —
poster art, a picture, or none of it, with its own blur and tint — and picking it lays that down
too. Anything it doesn't name is left as you had it. All of them live in one table
(`app/theme/presets.ts`), and an entry there is a theme everywhere.

*Settings → Appearance* is three tabs: **Theme** (the grid, filtered to dark or light),
**Background** (what sits behind the app, and how blurred), and **Display** (app scale, poster
size, the performance switch and a global CSS box).

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

### Built for a remote

The app is driven by up, down, left, right, OK and back as often as by a mouse. That is a
constraint on every screen, not a mode: real `<a>`/`<button>` elements throughout, a `focus`
style anywhere there's a `hover` style, decorative overlay buttons taken out of the tab order,
and nothing that depends on typing or pointing. Spatial navigation is handled centrally in
`app/plugins/dpad.client.ts`, and its focus geometry has a check beside it (`bun run check:dpad`)
— which also holds the BACK contract, where the page gets first refusal on every Android version
and back at the root backgrounds the app rather than closing it.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Sources

Ventic can search for a title if you tell it where to look. **It does not come with anywhere to
look, and it will not suggest one.**

A **source** is a URL you add under *Settings → Sources*, pointing at a server that speaks the
[Stremio addon protocol][stremio-sdk]:

```
GET  {source}/stream/movie/{imdbId}.json
GET  {source}/stream/series/{imdbId}:{season}:{episode}.json
→    { "streams": [ { "infoHash": "…", "title": "…", "name": "…" }, … ] }
```

That's the whole integration. Ventic runs no code from a source — it reads the JSON, ranks the
results and hands the one you pick to its own torrent engine. Add several and their results
merge, duplicates dropped, earlier sources preferred.

A stream can name a `url` instead of an `infoHash`, and Ventic plays that directly. That's what a
**debrid** addon answers with — Real-Debrid, AllDebrid, TorBox and the rest, configured on the
addon's own page — having already fetched the torrent on its servers. Nothing is downloaded to
the device and no swarm is joined, so those results are exempt from the seeder check and the disk
budget, and win the last tiebreak within a quality tier. Ventic holds no debrid credentials
itself: they live in the source URL you added, the same as any other addon setting.

Because it's that protocol, **any Stremio addon URL works**. Paste the `stremio://` link or the
`…/manifest.json` address; Ventic trims it to the base it needs and keeps any configuration the
addon put in the path.

### Adding a source by link

Ventic registers the `ventic://` URL scheme, so a page can offer a one-click install the way
addon pages already do for other players:

```html
<a href="ventic://your-addon.example.com/manifest.json">Add to Ventic</a>
```

The app opens (or comes to the front), shows the URL in full, and **asks before adding it** — a
link can never change what Ventic searches on its own. Under *Settings → Sources* there's also a
switch to handle `stremio://` links, since addon pages publish those rather than `ventic://` ones.

Only one app can own a scheme. On Linux, Ventic takes `stremio://` on first run **only if nothing
else answers it** — a machine with Stremio installed keeps its association, and the check runs
once, so a user who later turns the switch off does not get it back on the next launch. Windows
and macOS never claim it on their own: the switch is the only way, because a Windows registration
would silently shadow an existing Stremio install rather than lose to it.

The scheme association is written by the installers. Builds that were never installed
(`tauri dev`, a bare `.exe`, an unregistered AppImage) register it themselves at startup instead;
on Linux that needs `xdg-mime` and `update-desktop-database` on PATH. macOS reads it from the
bundle's `Info.plist` and can't change it at runtime, so the `stremio://` switch is a no-op there.

> [!WARNING]
> **This project does not host, run, bundle, endorse or recommend any source, and distributes no
> list of them.** What a given source offers, and whether you have the right to play it, is a
> matter between you and whoever operates it.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Your library

Watch history, progress, favourites, the watchlist and every preference on the settings page live
in this device's `localStorage`. There is no Ventic account and no Ventic server.

**A backup file** is what stops that meaning "one cleared webview from gone". *Settings → Account →
Save a backup* writes `ventic-backup.json` into your documents folder (a browser session downloads
it instead, and Android keeps it in `Download/Ventic`, where uninstalling Ventic leaves it), and
*Restore…* reads it back after showing what it holds. After a reinstall on Android it asks you to
choose the file, which on a TV takes a file manager app. It carries your sources too, so restoring
changes what the app searches — which is why it asks first. It deliberately leaves out
any key holding a credential: a backup is something you copy onto a stick and mail to yourself, and
a credential in one can't be taken back.

**Sync** keeps several screens in step without a server of ours in the middle. *Settings → Account
→ Sync* takes the address of a WebDAV folder you already have — a Nextcloud or ownCloud, a NAS,
a hosted drive, `rclone serve` — and every device reads and writes the same small file there.
Entries merge one at a time by when they changed, so a film watched on the laptop and an episode
watched on the TV both survive, and a deletion is remembered so the other screen doesn't hand it
back. Watch state, sources and preferences are three separate switches, and preferences start off:
a subtitle size that suits a laptop is the wrong one across a living room. Credentials never travel,
and nothing that names one machine (its download folder, its local files) does either.

**Profiles** split the library by person on one device. Each profile has its own history,
favourites, watchlist and taste in themes and subtitles; sources, the network and storage stay
shared. A child's profile carries a rating ceiling and a daily watch time, checked on every route
into the app, and one household PIN guards the grown-ups' profiles.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Privacy

- **No analytics, no telemetry, no crash reporting.** Nothing phones home.
- **No account and no server.** There is nothing to sign into, and watch state never leaves the
  device — unless you turn on sync, and then only for the WebDAV folder you named.
- **Credentials stay on the device.** Debrid keys, if you use one, live inside the source URL you
  added, and the backup file leaves credential-bearing keys out.
- **You decide what it can search.** With no sources configured, the app queries no one for
  releases at all.

Besides the sources you add and the peers your torrents connect to, Ventic reaches:

| Service | What for |
| --- | --- |
| **TMDB** (`api.themoviedb.org`, `image.tmdb.org`) | Every poster, backdrop, synopsis, cast list and rating, and the title → IMDb id lookup a source is keyed by. Used under the TMDB API terms, attribution shown under *Settings → About*. |
| **Stremio's public addons** | `opensubtitles-v3.strem.io` for the subtitle list, and `v3-cinemeta.strem.io` for the one case TMDB can't produce an IMDb id. A guest arrangement, not an agreement: if either stops answering, search reports it and playback carries on. |
| **YouTube** (`youtube-nocookie.com`) | A title's trailer, in YouTube's own embedded player on its no-cookie domain. |
| **GitHub** (`api.github.com`) | One request at startup asking whether a newer Ventic has been released — the public releases endpoint, unauthenticated, sending nothing but the request itself. |
| **GitHub** (`raw.githubusercontent.com`) | `supporters.json` from this repository, when *Settings → Support* is opened, and once when TMDB doesn't answer, to tell a blocked TMDB from no internet at all. A static file; Ko-fi is never contacted by the app. |
| **Addresses you type** | A Live TV playlist or Xtream server, and the WebDAV folder sync uses — each only once you have added it. Casting and the phone setup page stay on your own network. |

`app/utils/torrents.ts` additionally appends a handful of well-known public trackers to magnets
that carry none, as every torrent client does.

> This product uses the TMDB API but is not endorsed or certified by TMDB.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by
[SignPath Foundation](https://signpath.org). This covers the Windows installers (`.exe` and `.msi`).

- Committers and reviewers: [tilenpirih](https://github.com/tilenpirih)
- Approvers: [tilenpirih](https://github.com/tilenpirih)

Every signed release is built by this repository's
[release workflow](.github/workflows/release.yml) and approved by hand before it is signed.

Privacy policy: see [Privacy](#privacy) — no telemetry, and every service the app contacts is
listed there with the reason.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Install

Grab the latest build from the [Releases page][releases]. On Android, Ventic is also on
[Google Play](https://play.google.com/store/apps/details?id=com.ventic.app).

| Platform | Format | Notes |
| --- | --- | --- |
| **Linux** | `.deb`, `.rpm`, `.AppImage` | Needs `mpv` and `ffmpeg` from your package manager |
| **Windows** | `.msi`, `.exe` (NSIS) | Ships its own mpv and ffmpeg; WebView2 comes with Windows 11 and updated Windows 10 |
| **Android / Android TV** | `.apk`, [Google Play](https://play.google.com/store/apps/details?id=com.ventic.app) | One build for phones and TVs. The two are signed with different keys, so switching between them is an uninstall — back up first (*Settings → Account*) |
| **macOS** | `.app`, `.dmg` | Apple Silicon; carries its own libmpv, so nothing to install first. Unsigned — [one command before the first launch](#opening-it-on-macos) |

First run has no sources and searches nothing. Add one under *Settings → Sources*, or skip that
entirely and use it as a torrent client — paste a magnet on the Downloads page and it plays.

### Staying up to date

Ventic checks once at startup whether this project has published a newer release, and puts a
badge in the toolbar when it has. *Settings → About* is where it lands: release notes, and one
button.

What that button does depends on how you installed it, because replacing files another program
is keeping track of does more harm than an out-of-date app:

| How you installed it | What the button does |
| --- | --- |
| `.AppImage`, `.msi`, `.exe`, `.app`/`.dmg` | Downloads, verifies and installs it, then offers to restart. Windows closes the app to run its installer; Linux and macOS keep running until you restart. |
| `.deb`, `.rpm`, or a distro package (AUR, Nix, …) | Nothing — those files belong to `apt`, `dnf` or your package manager, and it will offer the new version itself. The panel says so and links to the release. |
| Android / Android TV (`.apk`) | Downloads the new `.apk` and hands it to Android's installer. Every release is signed with the same key, so it upgrades in place and keeps your library. |
| Android from Google Play | Opens the Play listing. Play updates it, usually on its own. |
| Built from source | Nothing to replace. `git pull` and build again. |

Updates are verified against a signing key built into the app, so a bundle that wasn't produced
by this project's release workflow is refused. The check itself is one request to GitHub's public
API — no account, nothing about you, and *Not now* stops it mentioning that version again.

> Updating never touches your library: watch state, favourites and settings live in the webview's
> own storage, which survives an install. *Settings → Account* can still export a backup first.

### Opening it on macOS

The macOS builds are **unsigned**. Signing them means Apple's Developer Program at €99 a year,
which a free project with no income doesn't have — so macOS refuses the app the first time you
open it, usually with *"Ventic is damaged and can't be opened. You should move it to the Trash."*

Nothing is damaged. That message is what Gatekeeper says about a downloaded app when no paid
certificate vouches for it. Drag Ventic to Applications, then clear the quarantine flag the
download arrived with:

```bash
xattr -dr com.apple.quarantine /Applications/Ventic.app
```

Open it normally afterwards and it stays open — the app is ad-hoc signed, so once the flag is gone
macOS treats it like anything else. This is per install, not per launch.

> Control-click → *Open* was the old way round this and stopped working in macOS 15 (Sequoia),
> where Apple removed that override; *System Settings → Privacy & Security → Open Anyway* only
> appears for apps that are signed but not notarised, which isn't this. The command is the one
> route that works on every version.

Run it on a build you fetched from the [Releases page][releases] — that command is you telling
macOS you trust the file, so it deserves the same care anywhere else you're told to type it.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Configuration

Everything user-facing lives in *Settings* and is stored locally. Build-time keys go in `.env`
(see [`.env.example`](.env.example)):

| Variable | Required | What it does |
| --- | --- | --- |
| `TMDB_API` | yes | All metadata. A free key from [themoviedb.org][tmdb-key]. |
| `TAURI_DEV_HOST` | no | The address an Android device reaches your dev server on. |

A build's `TMDB_API` ships inside the client bundle, so a released copy can be cut off if that
token is ever revoked. *Settings → About* takes a token of the user's own to use instead, which is
the way back from that without waiting for a release. It is left out of backup files.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Build from source

**Prerequisites**

- [Bun](https://bun.sh) — enforced by `preinstall`, npm and pnpm are rejected
- The [Rust toolchain](https://rustup.rs/) (stable), via rustup rather than a distro package
- The [Tauri 2 system prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS
- `mpv` and `ffmpeg` on PATH for the Linux desktop build; on macOS, `brew install mpv` — the
  player links libmpv, so it has to be there before anything will compile

```bash
bun install
bun run tauri:dev            # the app
bun run tauri:dev:android    # …on an attached phone or TV box
bun run dev:tauri:tv         # …on the attached TV box in particular
bun run dev:tauri:phone      # …on the attached phone, uninstalled again afterwards
bun run dev                  # front end only, in a browser
bun run lint                 # before finishing
```

```bash
bun run build            # native bundles for the machine you're on
bun run build:windows    # Windows .exe, cross-compiled from Linux
bun run build:android    # APK for phones and TV boxes
```

`bun run build` produces `.deb` / `.rpm` / `.AppImage` on Linux, `.msi` + `.exe` on Windows,
`.app` + `.dmg` on macOS.

<details>
<summary><b>Windows from Linux</b></summary>

<br/>

`bun run build:windows` cross-compiles a working `ventic.exe` — cargo-xwin supplies the MSVC
headers and import libraries, lld-link does the linking. Tauri embeds the frontend, so the only
things that have to travel with the binary are the `mpv/` folder beside it and the WebView2
runtime, which ships with Windows 11 and any updated Windows 10.

Setup, once:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
rustup target add x86_64-pc-windows-msvc
cargo install cargo-xwin --locked
```

Two limits, both measured rather than assumed:

- The **NSIS installer** needs a native `makensis` (Arch: `yay -S nsis`). Without it the script
  skips bundling and just hands you the `.exe`.
- A **`.msi` cannot be produced off Windows** — the Tauri CLI rejects the bundle type outright,
  because WiX is Windows-only tooling. Run `bun run build` on the Windows machine for one.

macOS is different again: no redistributable SDK and local codesigning, so it has to be built on
a Mac, with `brew install mpv` first. libmpv is linked into the binary rather than launched, so
the build fails without it — and because the linker records Homebrew's absolute paths, the `.app`
would then die on any Mac that has no Homebrew. `scripts/build/macos/bundle-dylib.ts` runs as Tauri's
`beforeBundleCommand`, in the one moment when the binary exists and the bundle does not: it walks
the dylib graph with `otool`, copies libmpv and the ffmpeg tree behind it into
`Contents/Resources/dylibs`, rewrites every load command to `@executable_path` with
`install_name_tool`, and ad-hoc signs the whole lot, because rewriting a Mach-O invalidates its
signature and Apple Silicon kills a process whose signature is broken. Those tools ship with the
Xcode command line tools, so there is nothing else to install. `bun run build` then re-opens the
finished `.app` and fails if anything still points outside it — the one failure that is invisible
on the machine that built it.

Releases are Apple Silicon only. A universal binary would have to link a universal libmpv, and
Homebrew bottles are single-arch, so the `x86_64` half fails at the linker; an Intel `.dmg`
needs an Intel machine or runner rather than a flag.

The Rust half can still be *type-checked* from Linux, which catches most of what a Mac would:

```bash
rustup target add aarch64-apple-darwin
cargo check --manifest-path src-tauri/Cargo.toml --target aarch64-apple-darwin
```

`objc2-exception-helper` compiles one Objective-C file on the way through and needs a compiler
that understands `-arch`; nothing is linked during a check, so pointing
`CC_aarch64_apple_darwin` at a script that just writes an empty object file is enough to get past
it.

</details>

<details>
<summary><b>Android</b></summary>

<br/>

Needs a few things the desktop build doesn't, and both Android scripts refuse with instructions
if any are missing:

- `rustup` (a distro-packaged rust can't add the Android targets) plus
  `rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android`
- Android SDK + NDK, with `ANDROID_HOME` exported
- JDK 17–21 — Gradle's Android plugin rejects anything newer

Setup from nothing, on Linux:

```bash
# 1. JDK. Anything newer than 21 is rejected by Gradle's Android plugin.
sudo pacman -S jdk21-openjdk        # Debian: sudo apt install openjdk-21-jdk
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk

# 2. SDK + NDK. Android Studio can do this, or the command-line tools alone:
export ANDROID_HOME="$HOME/Android/Sdk"
sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0" "ndk;29.0.14206865"

# 3. Rust targets.
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
```

Put `JAVA_HOME` and `ANDROID_HOME` in your shell profile — every command needs them, and the
failure without them is a Gradle stack trace.

The APK is debug-signed, because a release APK is unsigned and Android won't install one. Rust
dependencies are still optimised, so streaming keeps up.

**Developing against a phone**

```bash
bun run tauri:dev:android    # whatever is attached; it asks if that is more than one
bun run dev:tauri:tv         # the attached Android TV
bun run dev:tauri:phone      # the attached phone or tablet
```

Same hot-reloading frontend as the desktop `tauri:dev`, running on the device. The last two pick
between a phone and a TV plugged in at the same time — `ro.build.characteristics` says which is
which — so neither has to be unplugged and no serial is written down anywhere.

`dev:tauri:phone` also **uninstalls the app again when you stop it**. A dev build is a debug APK
pointing at a laptop's `:3000`: useless as soon as the session ends, and in the way of a release
one, since Android refuses to install over a differently-signed package of the same id. The TV
keeps its copy — that is the test device, and an uninstall takes its library and downloads with
it. Getting the phone
ready, once: *Settings → About phone → tap "Build number" seven times*, then *Developer options →
USB debugging on*. Plug it in, run `adb devices`, and accept the **"Allow USB debugging?"**
dialog — until you do it lists as `unauthorized` and nothing will install. An empty list instead
means the cable is charge-only, or the USB mode needs changing to "File transfer".

The script checks the toolchain, confirms adb can see a device, and runs
`adb reverse tcp:3000 tcp:3000` so the phone's `localhost:3000` comes out of your laptop —
without that the webview loads nothing.

Watching what it's doing:

```bash
adb logcat -s Ventic:V chromium:V RustStdoutStderr:V   # app + webview console + Rust
scrcpy                                                 # the screen, on your desktop
scrcpy --stay-awake --turn-screen-off                  # …with the phone's own screen off
```

`scrcpy` forwards your mouse and keyboard too, which is the quickest way to exercise the d-pad
paths (arrow keys and Enter) without a TV remote. For real devtools, open
`chrome://inspect/#devices` in Chrome with the phone connected — that is where a codec failure or
a CORS problem actually explains itself.

For an APK to hand to a TV box:

```bash
bun run build:android
adb connect <tv-ip>:5555     # TV: Developer options → Network debugging
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

**Without a device at all**

`bun run tauri:dev` starts the torrent engine on `127.0.0.1:3030` and the frontend on
`localhost:3000`. Open `http://localhost:3000` in a normal browser while it runs: there is no
Tauri there, so the app takes the same `<video>` player Android does, against a real engine.
Chrome's device toolbar then gives you the phone layout, touch emulation and coarse-pointer
controls. What it does *not* cover is the device's codecs, the immersive/landscape switch, or the
BACK key — those need real hardware. Reopening after a back-out is worth trying on a device too:
it is a different code path from a cold start, and it used to crash.

</details>

<details>
<summary><b>The bundled mpv</b></summary>

<br/>

Linux uses the system mpv. Windows has none to borrow, so `scripts/build/mpv.ts` downloads a build (the
statically linked community one mpv.io points at), checks it against a pinned sha256 and drops it
in `src-tauri/mpv/`. `tauri.windows.conf.json` declares it as a resource, so the installer puts it
next to `Ventic.exe` — which also means the raw `.exe` only plays if the `mpv/` folder travels
with it. Both build scripts do this for you; to bump the version, edit the `BUILD` constant in
`scripts/build/mpv.ts` and delete `src-tauri/mpv/`.

mpv is GPLv2+, so handing out its binary is redistributing GPL software. The same script writes
`mpv/LICENSE.txt` — the licence in full, the exact upstream build and mpv commit it was made from,
and a written offer of source — and the bundler drops it beside `mpv.exe`. The upstream archive
carries no licence of its own, so that file is the only copy a user ever gets: don't take it out
of the resources list in `tauri.windows.conf.json`.

</details>

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Architecture

```mermaid
flowchart TD
  subgraph Window["Ventic window"]
    UI["Nuxt 4 + Vuetify 4 + UnoCSS<br/>library, browse, settings"]
    Player["MpvPlayer.vue<br/>one command protocol"]
    UI --> Player
  end

  subgraph Shell["Tauri 2 Rust shell"]
    Mpv["Embedded mpv<br/>player.rs (X11) / player_windows.rs (Win32)"]
    Engine["librqbit torrent engine<br/>127.0.0.1:3030"]
    Ff["ffmpeg: seek frames, silence map"]
  end

  subgraph Android["Android"]
    Exo["ExoPlayer (Player.kt)"]
    Svc["DownloadService (Downloads.kt)"]
  end

  subgraph Net["Network"]
    Tmdb["TMDB"]
    Src["Your sources (Stremio addon protocol)"]
    Subs["OpenSubtitles addon"]
    Peers["BitTorrent peers"]
  end

  Player --> Mpv
  Player --> Exo
  Player --> Engine
  Player --> Ff
  UI --> Engine
  UI --> Tmdb
  UI --> Src
  UI --> Subs
  Engine --> Peers
  Svc --> Engine
```

<details>
<summary><kbd>Stack and repo layout</kbd></summary>

<br/>

**Stack**

- **Shell:** Tauri 2 (Rust), system webview
- **Frontend:** Nuxt 4, Vue 3, Vuetify 4, UnoCSS, Pinia, TypeScript
- **Engine:** [librqbit][librqbit], in-process, HTTP API on `127.0.0.1:3030`
- **Player:** libmpv embedded natively; ExoPlayer on Android; webview `<video>` elsewhere

**Repo layout**

```
app/
  components/      MpvPlayer.vue and the rest of the UI
  pages/           routes — browse, detail, watch, downloads, settings
  stores/          library, downloads, settings, ui, updates (Pinia)
  utils/           torrents, subtitles, tmdb, backup, htmlvideo, dpad, updates
  plugins/         dpad, deep links, drawer swipe
  theme/           MD3 palette generation and the 26 presets
src-tauri/
  src/             lib.rs, player.rs (X11), player_windows.rs, player_unsupported.rs
  gen/android/     MainActivity.kt, Player.kt (ExoPlayer), Downloads.kt (foreground service)
scripts/           build, mpv fetch, and the check:* self-checks
```

Three notes for anyone changing the Rust side:

- The embedded player has **one file per windowing system**. Keep all three in sync when adding
  or changing a `player_*` command, or the other targets stop compiling.
- Cargo resolves `[target.'cfg(…)'.dependencies]` against the **target triple only** — Tauri's
  `desktop`/`mobile` cfgs work in `#[cfg(…)]` but not there, so a dep gated on `cfg(desktop)` is
  silently never linked. Spell the triples out.
- `tauri_plugin_single_instance` must be the **first** plugin registered, or a second launch
  won't forward its deep link to the running app.
- The updater is **not** a plugin every install may use. `can_self_update` refuses anything the
  tauri bundler didn't package — a `.deb`, an AUR build, a Nix store path — because the plugin's
  Linux path would otherwise rename the binary away and write over it. Add a bundle type there,
  not a caller-side check.

</details>

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Tests

Logic worth trusting has a self-check beside it rather than a test framework — plain Bun scripts
with assertions, no fixtures, no runner:

```bash
bun run check:torrents          # source fan-out, release ranking, disk budget, seeding
bun run check:player            # the <video> backend's answers to mpv's protocol
bun run check:dpad              # remote/d-pad focus geometry, and the Android BACK contract
bun run check:library           # …including the backup file's round trip
bun run check:subtitles
bun run check:theme             # contrast of every generated colour pair
bun run check:swipe
bun run check:boot              # the two screens a failed or slow start puts up
bun run check:perf
bun run check:android-downloads
bun run check:updates           # version ordering, and the GitHub release shape
bun run check:downloads         # playback holding the downlink, next-episode prefetch, whole seasons
bun run check:calendar          # who is followed, air-day arithmetic, what counts as new
bun run check:ratings           # the episode heatmap's scale
bun run check                   # every check:* at once, types last
```

`check:torrents` also takes `--live <source-url> <imdb-id>` to search a real source, skipped by
default because there isn't one to search.

For a torrent to test playback with, any of the freely-licensed films on
[webtorrent.io/free-torrents](https://webtorrent.io/free-torrents) works, as does the torrent link
on any [archive.org](https://archive.org) item page.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## FAQ

**Does Ventic provide content?**
No. It hosts nothing, indexes nothing, and ships with no sources configured. What you can search
depends entirely on the URLs you add yourself.

**Why won't you bundle a default source?**
Because a player that comes with sources built in is a distribution channel for them. With an
empty list, Ventic is just a player. That line is what makes this publishable, and it isn't up
for negotiation (see [`CLAUDE.md`](CLAUDE.md)).

**Do I need a source at all?**
No. The engine, the magnet box and the downloads UI are a complete torrent client on their own.

**Is Ventic affiliated with Stremio?**
No. It only speaks the same open addon protocol, a documented HTTP+JSON API with several
independent implementations.

**Why is there no plugin system?**
A source is a URL that returns JSON. Running third-party code from one would add an RCE surface
and nothing else.

**Why Tauri instead of Electron?**
The system webview and a Rust backend. The Rust side is what lets a real mpv window sit inside
the page, and the BitTorrent engine run in-process instead of as a sidecar.

**Does it work on a TV?**
Yes. There's an Android TV build, and every screen is reachable with a d-pad.

**macOS says Ventic is damaged. Is it?**
No. It's unsigned, and macOS says that about any downloaded app without a paid certificate. One
command clears it: see [Opening it on macOS](#opening-it-on-macos).

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Contributing

[Issues][issues] and pull requests are welcome.

1. Fork, then follow [Build from source](#build-from-source).
2. Branch, make the change, run `bun run lint` and any relevant `bun run check:*`.
3. **Every UI change is also a TV change** — read
   [`.claude/skills/tv-remote-ui/SKILL.md`](.claude/skills/tv-remote-ui/SKILL.md) before touching
   anything interactive. Real `<a>`/`<button>` elements, a `focus` twin for every `hover`, and
   nothing that needs a pointer.
4. Open a PR describing the change and why, with a screenshot for anything visual.

Two things that will be closed without discussion: adding a default, fallback, suggested or
example source URL anywhere in the repo, and adding a source registry, directory or bundled list.
See the FAQ above.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Legal

> [!IMPORTANT]
> Ventic is a general-purpose BitTorrent client and media player. It hosts nothing, indexes
> nothing, and ships with no sources configured.

Copyright in a work is unaffected by the software used to play it. Whether you may download or
share a particular file is a question about that file and the law where you are, and it is yours
to answer.

If you believe a **source** is distributing your work without authorisation, that source is a
server operated by a third party with no relationship to this project — the report belongs with
its operator or their host. This repository contains no links to infringing material; if you
believe otherwise, open an issue and it will be looked at.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## Acknowledgements

- **[librqbit][librqbit]** — the BitTorrent engine, embedded rather than shelled out to.
- **[mpv][mpv]** — the reason playback works at all. GPLv2+; the Windows build redistributes it
  with its licence and an offer of source.
- **[Tauri][tauri]**, **[Nuxt][nuxt]**, **[Vuetify](https://vuetifyjs.com/)**,
  **[UnoCSS](https://unocss.dev/)** — the shell and the front end.
- **[TMDB](https://www.themoviedb.org/)** — every poster, backdrop and synopsis.
- **The Stremio addon protocol** — an open, documented, boring HTTP API, which is exactly what a
  source integration should be.
- **[Nuxtor](https://github.com/NicolaSpadari/nuxtor)** — the Nuxt + Tauri template this started
  from.

<p align="right"><a href="#readme-top">&#9650; back to top</a></p>

## License

[MIT][LICENSE] © Ventic contributors.

Ventic's own source only. Components it ships or depends on keep their own terms — in particular
mpv (GPLv2 or later), which the Windows build bundles as a separate executable. A binary
distribution that includes mpv must carry mpv's licence and an offer of its source.

<br/>

<div align="center">
<img src="public/logo.svg" width="40" alt="">
<br/><br/>
<sub>Built to be used from a sofa. &middot; <a href="https://ko-fi.com/ventictv">Support it on Ko-fi</a>
&middot; <a href="#readme-top">&#9650; back to top</a></sub>
</div>

<!-- links -->

[releases]: https://github.com/ventic/ventic/releases
[issues]: https://github.com/ventic/ventic/issues
[license]: LICENSE
[tauri]: https://v2.tauri.app/
[nuxt]: https://nuxt.com/
[librqbit]: https://github.com/ikatson/rqbit
[mpv]: https://mpv.io/
[stremio-sdk]: https://github.com/Stremio/stremio-addon-sdk
[tmdb-key]: https://www.themoviedb.org/settings/api

<!-- badges -->

[badge-version]: https://img.shields.io/github/v/release/ventic/ventic?style=for-the-badge&labelColor=1a1a1a&color=FF5555&label=version
[badge-license]: https://img.shields.io/badge/license-MIT-FF5555?style=for-the-badge&labelColor=1a1a1a
[badge-tauri]: https://img.shields.io/badge/Tauri-2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white&labelColor=1a1a1a
[badge-nuxt]: https://img.shields.io/badge/Nuxt-4-00DC82?style=for-the-badge&logo=nuxt&logoColor=white&labelColor=1a1a1a
[badge-engine]: https://img.shields.io/badge/engine-librqbit-DEA584?style=for-the-badge&logo=rust&logoColor=white&labelColor=1a1a1a
[badge-platforms]: https://img.shields.io/badge/Linux%20%C2%B7%20Windows%20%C2%B7%20macOS%20%C2%B7%20Android%20TV-8a8a8a?style=for-the-badge&labelColor=1a1a1a
