# Ventic

Nuxt 4 + Vuetify 4 front end, Tauri 2 (Rust) back end. A media library over an
embedded BitTorrent engine, playing into a real mpv window that the Rust side
keeps glued to a box in the page. Targets desktop **and Android TV**.

## Working here

- `bun` only (`preinstall` enforces it). `bun run tauri:dev` for the app,
  `bun run dev` for the browser-only front end, `bun run lint` before finishing.
- `bun run build` makes native bundles, `bun run build:windows` a cross-compiled
  `.exe`, `bun run build:android` an APK. `.msi` and macOS need their own OS.
  There is no CI — builds are local. See the README for what plays where.
- The mpv backend has one file per windowing system: X11 in
  `src-tauri/src/player.rs`, Win32 in `player_windows.rs`, macOS in
  `player_macos.rs` (+ `player_render_mac.rs`), and stubs in
  `player_unsupported.rs` for Android. Keep all four in sync when you add or
  change a `player_*` command, or the other targets stop compiling. The IPC
  socket the two unix backends share is `player_socket.rs`.
- **macOS is not a child window, it is libmpv in-process.** The platform embeds
  no other process's window and mpv's Cocoa output takes no `--wid`, so there is
  no process to parent: the app links libmpv, sets `vo=libmpv`, and renders the
  frames itself into an `NSOpenGLView` (`player_render_mac.rs`). Two rules follow.
  The view goes **under** the WKWebView, whose background is switched off while a
  film is up — so macOS uses Android's compositing (`behind`, the `ventic-video`
  class, DOM input) with mpv's protocol, and punches no cutouts. And AppKit, the
  GL context and `mpv_render_context` are all the **main thread's**: hop with
  `run_on_main_thread`, and never hold the `PlayerState` lock across a hop that
  needs it back.
- Control is still the IPC socket even there — libmpv honours
  `input-ipc-server`, so `player_socket.rs` and every command the frontend sends
  work unchanged. The C API is used only to create the handle, load the file and
  tear it down. `player_status` has no process to watch, so it asks
  `idle-active` instead.
- You can type-check the macOS build from Linux, which is worth doing before
  claiming it works: `rustup target add aarch64-apple-darwin` then
  `cargo check --target aarch64-apple-darwin`. It gets as far as
  `objc2-exception-helper`, which compiles a `.m` file — point
  `CC_aarch64_apple_darwin` at any stub that writes an object file (nothing is
  linked during a check).
- Where mpv can't be run at all (Android, a plain browser) the player falls
  back to the webview's `<video>`. `app/utils/htmlvideo.ts` answers the *same*
  mpv command/property protocol, so `MpvPlayer.vue` is one component with one
  `native` flag rather than two players — a new control needs no second
  implementation, but a new mpv property does need a line in the shim's `READ`.
  `bun run check:player` covers the translation.
- **`MpvPlayer.vue` is one component and four composables**, because four of
  the things it was doing are not about being a player at all.
  `useNativeSurface` is a box on a page, a scale factor and the holes the
  chrome shows through — it owns the *only* copy of that arithmetic, so
  `player_start` placing the window and the frame loop keeping it there can
  never disagree about where the picture is (`check:player` fails on a second
  one). `useSeekPreview` is ffmpeg and a piece bitfield, and answers
  `heldSpan` as well as the hover frames because both want the same cached
  bitfield. `usePlayerAudio` is a per-title setting and one filter chain.
  `useSubtitleSync` is the delay, the rate and what the last pass had to say.
  What is left is the component's actual job: controls, a template, and the
  `native` flag. Each is built where its first reader is rather than under its
  own heading — a `const` destructure is a TDZ throw, not a style note.
- **A decoder may say yes and then die, so Android carries its own.** Android
  answers `format_supported=YES` for E-AC-3 on a device whose only decoder is
  the vendor's Dolby one (`media_codecs_dolby_c2.xml` is the sole file on a
  Pixel that mentions eac3), and that decoder then rejects the first frame of
  streams FFmpeg decodes without a complaint — `work failed to complete: 14`,
  fourteen milliseconds after a clean configure. There is nothing for
  `setEnableDecoderFallback` to reach for, because it only covers a decoder that
  fails to *initialise* and there is no second decoder anyway, and a WEB-DL
  usually carries one audio track — so one frame ended the whole film. That is
  what "the same link plays in other apps" meant: every other Android player
  ships FFmpeg. `retryInSoftware` in `Player.kt` is the answer, and the shape of
  it matters. The device decoder is tried **first** and the FFmpeg renderer only
  after it has actually failed, because `FfmpegAudioRenderer` answers
  FORMAT_HANDLED without ever asking whether the sink could have passed the
  stream through — preferring it from the start would quietly end Dolby
  passthrough for every TV wired to a receiver. The flag resets per film, so one
  bad track costs the next one nothing, and the retry is posted rather than run
  inside the listener that reported the error. The decoder itself is not on
  Maven (it links FFmpeg, licensed separately), so `bun run
  build:android-ffmpeg` builds it from the media3 and FFmpeg sources and the
  ~3 MB `.aar` is committed under `app/libs/` — CI only ever checks it out. Four
  files have to agree on a version and a filename and nothing compiles the
  agreement; `bun run check:player` holds them. That retry is audio-only — the
  module has no working video decoder (`ExperimentalFfmpegVideoRenderer` is a
  stub in every media3 release so far), so a video failure isn't retried.
- **The same `work failed to complete: 14` on a video track is usually the
  container, not the decoder.** XviD's muxer writes an MP4 with no decoder header
  in `esds`, only in-band, and media3 reads the next descriptor as that header
  unchecked — so MediaCodec is configured with one stray byte and the first frame
  dies. `Mpeg4Headers.kt` wraps the extractors and puts the real header (from the
  first keyframe) back; both media source routes in `Player.kt` must read through
  it, which `check:player` holds. Before blaming a codec, `ffmpeg -c copy` the file
  and play the copy: if the remux plays, it is the container. The same wrapper
  carries two Matroska repairs. A track compressed with anything but header
  stripping (mkvmerge zlib-compresses PGS subtitles by default) made media3 throw
  `ContentCompAlgo 0 not supported` and fail the whole film, so it is left out.
  And an AAC track laid out by a PCE (FFmpeg's 7.1) read as 0 channels and lost
  the track selection to a stereo commentary, so its channels are counted.
- **Nothing tells the desktop a film is on, so the app does.** Two hours of
  playback is two hours of no input, which every idle timer reads as an empty
  room — the screen blanks, or the machine suspends, mid-film. mpv would
  normally say otherwise itself, but only from a window it owns: on X11 it is
  embedded in ours and gets no further than the X server's own blanker, which no
  desktop of the last fifteen years asks, and on macOS it has no window at all
  (`vo=libmpv` — we draw the frames). `src-tauri/src/awake.rs` answers for both:
  one `keep_awake(on)` command, called from `MpvPlayer.vue` while
  `started && !paused` — so pausing lets the screen go, exactly as mpv does. It
  is a D-Bus inhibit on Linux (`org.freedesktop.ScreenSaver` *and*
  `org.freedesktop.PowerManagement.Inhibit`, because no desktop implements both,
  taken on a connection of their own so that dropping it releases them however
  the app goes down) and an `IOPMAssertion` on macOS. The other two targets
  already had an answer and it stays a no-op there: Windows is mpv's own window
  thread (`SetThreadExecutionState` is per-*thread*, and a command's isn't one
  that lives), Android is `FLAG_KEEP_SCREEN_ON` in `MainActivity.setPlayerMode`.
  `bun run check:player` holds the command name across the three files that have
  to agree on it — nothing else does, and the failure is a film that plays
  perfectly and a screen that blanks twenty minutes in.
- **The close button hides the window by default, and a film has to hear of it.**
  *Close to tray* (`app.vue`) sets `ui.inTray` before it hides: a film pauses
  where it is and goes on downloading, a channel is left, since paused it would
  hold the one stream many subscriptions allow. mpv takes no command before a
  file is open, so the pause is asked for again at `loaded`. Coming back the other
  way, a cast brings the window up itself (`show_window` in `play`, cast.rs), or a
  film sent to a hidden Ventic is only ever heard. `check:boot` holds both.
- **The desktop's media keys are `media_session`, and only Linux answers yet.**
  `src-tauri/src/media.rs` publishes the film on screen as an MPRIS player
  (`org.mpris.MediaPlayer2.ventic`) and hands what `playerctl`, a panel widget
  or a keyboard's play key asks for back to the page as `media://command`,
  which `MpvPlayer.vue` answers with its own buttons' functions. `None` takes
  it off the bus — by name, before the socket goes, or a widget offers to
  pause a closed film. Windows (SMTC) and macOS (`MPNowPlayingInfoCenter`)
  are each a `platform` module that doesn't exist yet; the page needs nothing
  new for them. Android is two halves and neither is `media.rs`. Keys that
  come through the window — a remote's, a wired headset's — are handed to the
  page by `MainActivity` while the player holds them (`holdMediaKeys`), as the
  `Media*` keydowns the player's own key handler answers: a phone's WebView
  never passes them on, and the key then went to whichever app played last.
  What never comes through a window — a Bluetooth headset, the Assistant's
  "pause" — goes to a media session, which is a media3 `MediaSession` on the
  ExoPlayer in `Player.kt`, up only while a film is. `cargo test --lib media`
  runs the MPRIS half on the real session bus; `check:player` holds the names.
- The torrent engine hashes pieces with aws-lc, which assembles its x86_64 fast
  paths with **NASM** — a tool Linux has packaged and Windows does not, so a
  Windows build dies in `aws-lc-sys`'s build script long before any of our code.
  `src-tauri/.cargo/config.toml` sets `AWS_LC_SYS_PREBUILT_NASM=1` to take the
  objects the crate ships for that target instead. It is scoped to Windows
  x86_64 by aws-lc-sys itself, so it changes nothing on any other host.
- **The engine has a peer port on Android and Linux, and nowhere else.**
  librqbit opens none unless asked, and without one it announces a port
  nothing listens on (4240) — so a peer behind a home router can never reach
  us, and a thin release is only its few peers with an open port: on the TV,
  3 of ~2000 advertised, stalling a film at 0.03 MiB/s. `listen` in
  `run_torrent_server` opens a random port each launch and asks the router to
  forward it over UPnP (a `rust UPnP` entry in the router's mapping table is the
  proof). That reaches nobody behind a second NAT — the test network's router
  has a private address on its own WAN side, and in 19 minutes no peer ever
  connected in — so what it buys is only where the router's address is public.
  Not on Windows or macOS, where binding one puts a firewall dialog up
  at launch; turning it on there is removing that `cfg!`. A bind that fails
  takes the degraded no-DHT path, never the engine down.
- **The VPN kill switch is a bind, not a detector.** *Settings → Network → VPN*
  ties the engine to one interface (librqbit's `bind_device_name`:
  `SO_BINDTODEVICE`, `IP_BOUND_IF`), so when the tunnel drops there is simply
  no route out — nothing polls for a leak, because anything that notices one
  does so after the tracker has logged it. `src-tauri/src/vpn.rs` is the two
  things a bind doesn't do. An interface that isn't there binds to **loopback**,
  never to nothing (`Binding::device_name` — `None` means every interface), so
  the engine still starts and still serves what's on disk. And a reconnecting
  VPN usually recreates its device under a new index, which the DHT's and uTP's
  sockets stay bound to for good, so `run_torrent_server` is a **loop** that
  starts the whole session over, 3030 included, when the index or the setting
  moves. Everything that held the old session has to hear about the new one:
  `cast::set_engine` puts a running mirror back up, `buffer::run(api, again)`
  puts stream windows back (the session restores torrents under the same ids,
  but as downloads) and must not `sweep`, and the speed limits are carried
  across because the page only sends them on a change. The setting is a file in
  the app data folder, not a `ventic.` key: the engine starts before any page,
  and a name like `wg0` means nothing on another machine. Linux and macOS only —
  `librqbit-dualstack-sockets` answers `BindDeviceNotSupported` on Windows, and
  Android's own *Block connections without VPN* is better than ours, so both
  get a line pointing at their own answer. `cargo test --lib vpn` binds a real
  leecher away from a loopback seeder and fails if it gets a byte.
- **A SOCKS5 proxy is mostly what has to be switched off with it.** librqbit's
  own `proxy_url` carries what is TCP — peers and HTTP trackers — and the rest
  would still leave from the real address, where one announce undoes the whole
  setting. So `proxy::apply` (`src-tauri/src/proxy.rs`) takes the DHT, the peer
  port and local discovery away, and the vendored engine asks a UDP tracker over
  HTTP on the same port instead (`over_http`; two of the app's six trackers
  answer that way). Anything new that talks to a swarm has to go through the
  proxy or be turned off there. A dead proxy stops torrents rather than letting
  them go direct, and a setting that can't be read back becomes a proxy nobody
  answers at (`NOWHERE`), for the same reason. The price is fewer peers, which
  the settings page says. It is reached through the interface the VPN setting
  names, loopback excepted, and restarts the engine through the same loop. The
  file it lives in (`engine-proxy`, app data) holds a password, so it is in no
  backup. A magnet lookup runs inside its own HTTP request and used to outlive
  `Session::stop`, still on the old proxy *and* the old interface: that is
  `until_stopped` in VENTIC.md. `cargo test --lib proxy` holds all of it.
- Linux uses the system mpv; Windows has none, so `scripts/build/mpv.ts`
  downloads one into `src-tauri/mpv/` and `tauri.windows.conf.json` bundles it as
  a resource. The build scripts call that before invoking tauri — a missing
  resource fails the build. macOS is neither: it *links* libmpv, so `brew install
  mpv` is a build dependency, and `build.rs` adds the Homebrew and MacPorts lib
  directories to the linker's search path because neither is on it. The linker
  records those absolute paths, so the .app carries its own copies.
  `scripts/build/macos/bundle-dylib.ts` stages them as `beforeBundleCommand` —
  the one moment when the binary exists and the bundle does not — walking the
  dylib graph with `otool`, rewriting every load command to `@executable_path`
  with
  `install_name_tool`, and `tauri.macos.conf.json` copies `src-tauri/dylibs/`
  into `Contents/Resources/dylibs`. Both tools ship with the Xcode command line
  tools, so mpv stays the only `brew install` a bundle needs. That staging
  directory is created by `build.rs` rather than the script, because
  `tauri_build` resolves its resource glob *during the compile* and fails a
  clone that has never been built, long before the script runs. All of it is
  then ad-hoc signed: rewriting a Mach-O invalidates its signature, and Apple
  Silicon kills a process whose signature is broken rather than ignoring it.
  `bun scripts/build/macos/bundle-dylib.ts <path.app>` re-checks a finished
  bundle, which is the only way to see the failure — the build machine has
  Homebrew, so a dylib left behind resolves fine there and nowhere else.
- **Those bottles make the CI runner the system requirement.** A Homebrew bottle
  records the macOS that built it as the oldest it will *load* on, and the .app
  carries forty of them — so `macos-latest` moving to macOS 26 in July 2026
  shipped a 0.5.1 that dyld SIGKILLed before main() on every Mac not yet
  updated, while its Info.plist still promised 10.13. Nothing noticed, because
  the build machine is always new enough. Two numbers now have to agree: the
  runner pinned in `.github/workflows/release.yml` and
  `bundle.macOS.minimumSystemVersion` in `tauri.conf.json` (Tauri's own default
  is 10.13, which the bundled dylibs cannot honour — set it). `bun run
  check:macos` compares them on any machine, and `bundle-dylib.ts` reads each
  dylib's real `minos` at bundle time and fails the build on a drift. Don't
  unpin that runner; pinning it *older* is a Homebrew question, since it bottles
  only the three most recent macOS.
- **Subtitles come from four places, and three of them count downloads.** The
  built-in Stremio addon is free and thin (Philosopher's Stone: nine languages,
  no English). OpenSubtitles' own API is the whole catalogue on the app's key
  (`OPENSUBTITLES_API`, from the build like TMDB's) — five downloads a day per
  household, the counter being `app_<key>_<ip>`; never switch its "under dev"
  on, which makes it one pool of 100 for every install. SubSource and SubDL are
  the user's own keys (7200 requests and 50 downloads a day). So in
  `utils/subtitles.ts` a `metered` file is listed on the provider's word and
  downloaded only when it is played; the automatic pick takes anything free or
  already read before one, and of those that cost, the one with most to spare
  (`SCARCITY`); every file read is kept in IndexedDB (`utils/shelf.ts`) and the
  chosen one filed under its progress key (`keepSubtitle`), so going back to a
  film costs nothing. A row that would spend a download says whose and how many
  are left (`quota`); a free one says Free. SubSource sends no CORS header and
  OpenSubtitles turns generic agents away, so both go through Rust (`http()`).
  Don't scrape, and don't build on services that do (Wyzie, the "unofficial"
  APIs): OpenSubtitles' site is captchas and its terms say no.
- **A subtitle file of the user's own is the fifth place, and it wins.** The
  panel's *Choose a file…* is a plain `<input type="file">`, so what arrives is
  bytes and never a path: they go through `probe` like any other file and reach
  mpv as text (`mpvSource`). Kept with the film as `own`, it comes back ahead of
  the film's own tracks — whoever went and found a file had seen what the film
  came with — until one of those is picked over it (`disownSubtitle`). There is
  no row on a television, which has nothing to choose a file with, and no
  `accept` on Android, where a type the system has no name for (`.ass`) is a
  file that can't be tapped. `parseCues` reads ASS as well as SRT, for its words
  alone: the page draws those, and mpv, handed the whole file, draws the styling.
- **Offline is whatever a download fetched while there was a network.**
  `downloads.start(…, keep)` hands every download to `prepareOffline`
  (`utils/offline.ts`) as it is added — not as it finishes, because Android
  freezes the page in the background and the plane has left by then: the
  title's TMDB pages (which `tmdb()` then keeps and falls back on, for titles
  `keeps` says are downloads), its poster, backdrop, logo and the episode's
  still (which every image helper prefers, `images`), and subtitles in the
  "choose automatically" language. What a spent quota turned away is asked for
  again by `catchUp` whenever there is a network. Offline (`online`), Movies,
  Shows and Home list what `onDevice` holds and a banner says so; the player
  puts the kept subtitles on with no search. `online` is not just
  `navigator.onLine`, which an always-on VPN keeps true with Wi-Fi and data
  off: TMDB giving no answer at all also counts (`tmdb()`, which gives up on one
  after 15 s and asks once more before saying so — a single lost page used to put
  the list being scrolled on its offline list), and only
  `reachable` — a `no-store` request — says it is back, because the HTTP cache
  answers TMDB pages with no network. Which kind it is the banner has to say:
  `blocked` is a network that answers and a TMDB that doesn't (some providers and
  DNS filters block it), found out by asking one other address the app reads
  anyway. A file of the user's own (`ventic.local`) is on the device like any
  download: readied as it is filed, kept and listed the same. Pictures are kept
  past that cache too (`keepImage`): TMDB's CORS header comes only with an
  `Origin` and no `Vary`, so the copy the title page's `<img>` cached fails a
  `fetch`. One that isn't kept is the placeholder (`MediaPoster`'s `fail`) until
  the network is back (`returns`), never the browser's broken-image icon. A cast carries
  the subtitles on screen the same way (`CastSubtitle`) — the text, not a link,
  so the television neither searches nor spends a download.
- **Chapters are mpv's alone.** The seek bar's marks, the chapter name in its
  bubble, PageUp/PageDown and the Skip intro / Skip credits button all read
  mpv's `chapter-list` (`app/utils/chapters.ts` decides which names are
  skippable). media3 exposes no Matroska chapters and `<video>` has none, so the
  shim answers no `chapter-list` and all of it stays off Android and the
  browser by having nothing to show. Audio delay is mpv's alone for the same
  kind of reason, and the panel offers it only `native`; crop-to-fill is the
  one that reaches all three (`panscan`, `object-fit`, ExoPlayer's resize mode).
- **An output that goes away must not take the audio track with it.** Without
  `audio-fallback-to-null` mpv that can open no device deselects the track
  (`aid=no`) and nothing brings it back, `ao-reload` included — so a Bluetooth
  speaker switched off ended the sound for the rest of the film. With it the
  track plays into nothing, `current-ao` says `null`, and the player's poll asks
  for `ao-reload` every few seconds until a device answers. The option is in all
  three mpv backends; `check:player` holds it.
- **The sleep timer leaves the player, it doesn't pause it** (`utils/sleep.ts`):
  leaving saves the place, and a television holds its screen on for a paused
  film. It lives on the `ui` store because the next episode is a new player.
- **The second subtitle line is `useSecondSubtitle`**, mpv's `secondary-sid` or
  the page's own cues. On Android it is downloaded files only: ExoPlayer hands
  over the text of one embedded track, the main line's. Put back by itself it
  never spends a metered download. mpv places the *foot* of that text, so
  `secondPos` has to add the height of it to clear the title bar.
- **The volume levelling is one setting and two implementations**, because
  there is no filter graph on Android. `app/utils/audio.ts` owns both: mpv is
  handed a `lavfi` chain over the `af` command (dynaudnorm for the levelling,
  and for the dialogue boost a `pan` that lifts the centre channel of a 5.1 mix
  — the layout is echoed back from `audio-params/channels`, and a stereo track
  falls back to a bell around 2 kHz), while ExoPlayer is sent the two settings
  themselves and `Player.kt` puts them on the platform's own LoudnessEnhancer
  and Equalizer. A chain mpv rejects answers `error running command` and keeps
  playing, which is what the retry in `applyAudio` is for. It is also two
  settings in two places: *Settings → Audio* is the default every film starts
  from, and the player's own Audio panel writes a `titleKey` entry in
  `ventic.audioByTitle` for the one film in twenty whose dialogue is inaudible —
  put back to the default, the entry is dropped again, so a later change to the
  default still reaches every film that never argued. `bun run check:audio`
  holds the chain, that fallback and the Kotlin seam.
- Playback starts through `downloads.start(key, …)`, never `startTorrent`
  directly: the store files the info hash under the title's progress key
  (`ventic.cached`), and that map is what lets an already-downloaded film play
  with no TMDB lookup, no source search and no peers. Call the util straight and
  the title silently loses its offline copy. That map is also read *backwards*
  (`filedAs`), because the downloads page is the one screen that starts from a
  torrent rather than from a title: without it Play there is a bare magnet, and
  a bare magnet plays perfectly and is then forgotten — no progress, no History,
  no Continue watching. A season pack only ever has an entry for the episode
  that was asked for, so the rest are read off the file name — safe only there,
  since the pack's siblings already say which show it is. Ambiguous means no
  id at all: writing progress onto the wrong film is worse than writing none.
- **Playback holds the downlink only until the film is on the disk.** `focus`
  pauses every other download while the file playing is still arriving, and
  `hold` (on the poll) starts them again the moment its last byte lands — so
  the next episode is coming down before this one ends. Inside a pack the
  engine fetches the file being read first (a `ventic:` change in the vendored
  librqbit; `cargo test --lib buffer` holds it), or the episode on screen
  waited behind every one named before it. Leaving the player puts back what
  it found (`planRelease`): a torrent already downloading when Play was
  pressed goes on downloading, and only what the play started is paused. That
  is `Started.running`, read off the engine inside `startTorrent` because
  `startTorrent` is what starts it. A play never narrows a torrent the engine
  already holds, only adds to it (`wantedFiles`), or a pack added whole lost
  every other file the first time one of them was played. `check:downloads`
  drives the real store through all of it against a fake engine — the only
  check that runs a store, because the bug was in the wiring.
- **A download on a drive that isn't plugged in is `away`, not gone.** The engine
  starts without it and keeps it in its session file, but `prune` in the downloads
  store drops what the engine doesn't hold, so one launch without the drive cost
  every film on it its `ventic.cached` entry for good. `src-tauri/src/away.rs`
  compares the file with the session before the HTTP API is up
  (`downloads_away`), `prune` keeps those and `cachedFor` answers none of them,
  and the downloads page names the folder. When the folder is there again, or is
  another one than it was (an empty mount point is a folder too), the engine
  starts over through the same loop a VPN does. `cargo test --lib away` and
  `check:downloads` hold it.
- **A film this device can't keep streams through a buffer instead.**
  `shouldStream` in `utils/torrents.ts` is the whole decision. *Automatic*
  (Settings → Storage) downloads a film that fits the budget — everything played
  longer ago evicted to make room, as ever — and streams one that doesn't, and
  streams everything on a drive under `MIN_LIBRARY`, which is what a TV box's
  own 2 GB is; *Stream only* keeps nothing. A stream is a torrent the engine is
  told to fetch a window of and to forget behind (`bufferWindow` turns the
  settings' minutes into bytes at the film's own bitrate), and **no librqbit
  release can do either**, so the crate is vendored with a patch:
  `src-tauri/vendor/librqbit`, its `VENTIC.md`, and `vendor/librqbit.patch`,
  which is the diff to read. `src-tauri/src/buffer.rs` applies the window every
  three seconds. Three rules follow. A stream lives in `ventic-streams` in the
  app's cache whatever the download folder says — giving the watched part back
  needs sparse files, and a FAT32 stick has none and can't even create a film
  over 4 GiB — and **that folder is what makes a torrent a stream**
  (`isStream`). No list: a backup would carry one to a device holding the same
  film as a download, and `sweep` deletes whatever a crash left in there at the
  next launch. A torrent the engine already holds stays what it was — only a
  new add is asked — so Play never turns a half-done download into a stream.
  And `release()` deletes a stream, so `focus()` of the torrent already focused
  (the next episode of a pack) must not release it. A stream is added paused and
  started by `buffer()` once its window is on. Since a stream has forgotten
  what already played, the subtitle sync reads only the unbroken stretch on disk
  around the picture (`heldAround`). A stream is only as quick as the one piece
  under its reader, and peers take whole pieces from anywhere in the window — so
  a slow peer holding that piece stalls the picture with the rest of the window
  on disk. The engine takes the next few a reader waits on off such a peer early
  (VENTIC.md), and ExoPlayer, whose defaults read that wait as a dropped
  connection and ended the film on it, never gives up on a torrent URL
  (`patient` in `Player.kt`) — mpv never did. A seek is the test for all of it:
  the start of a film hides a stall behind ExoPlayer's 50 s buffer, and the
  MediaTek decoder on the test TV never gave a frame back after one until
  media3's asynchronous queueing was switched off (`ensure()` in `Player.kt`) —
  a resumed film seeks as it opens, so it simply never started. `cargo test
  --lib buffer` runs the engine half over loopback; `check:torrents` holds the
  policy.
- Logic worth trusting has a `bun run check:*` script beside it
  (`check:dpad`, `check:torrents`, `check:subtitles`, `check:theme`,
  `check:library`, `check:player`, `check:swipe`, `check:boot`,
  `check:perf`, `check:android-downloads`, `check:updates`, `check:supporters`,
  `check:audio`, `check:people`, `check:cast`, `check:iptv`, `check:i18n`,
  `check:macos`, `check:signing`, `check:play-notes`, `check:steps`,
  `check:settings-search`, `check:downloads`, `check:profiles`, `check:ratings`, `check:calendar`,
  `check:import`).
  Add to those rather than pulling in a test framework. `bun run check` runs
  every one of them — it reads the names out of package.json rather than holding
  a list, so a check added today is in that sweep today. `bun run check:types` is
  the odd one out: a whole-app `vue-tsc` pass, which is the only thing that
  reads a template's bindings against its script's types — eslint never does.
  It needs a real `typescript` in `node_modules`, which is what the
  `resolutions` pin in package.json is for; vue-tsc patches `tsc.js` at load and
  a stripped redistribution has nothing to patch. The Rust half has `cargo test`
  beside it, which is where the two servers in `cast.rs` are held.
- **Every theme is generated, then contradicted, with the build.** `scheme()` in
  `app/theme/palette.ts` turns one colour into the whole MD3 token set with
  Google's own generator (`@material/material-color-utilities`), and `build.ts`
  lays a theme's hand-picked surfaces back over it — so a theme is the two or
  three colours it is actually *about*, and the forty-odd roles nothing here
  picks still exist and still contrast. Don't add a colour to one theme's
  `colors` block alone: it silently goes missing from the other 27. The user's
  own palette is different again — `generated`/`generatedLight` are placeholders
  whose colours are recomputed from `settings.source` as they are painted.
- **Vuetify is started with four themes and the one in use, never all 28.** It
  writes a block of CSS for every theme it knows, at every launch and again at
  every change of colour: 211 KB to paint one. So `REGISTERED` in `themes.ts` is
  the two every other theme is laid over and the two generated ones;
  `plugins/theme.client.ts` adds the user's own on `vuetify:before-create`, so
  the first page is drawn in it; and `prepareTheme` adds another as it is picked.
  The colours of the rest are `virtual:themes`, a file nuxt.config writes out of
  `build.ts`. Nothing the app starts on may import `palette.ts` or `build.ts` —
  that is Google's library, a tenth of the bundle, in every launch — so go
  through `loadPalette()`. `check:theme` holds both.
- **`app/theme/presets.ts` is the whole registry**, one entry per theme: the
  Vuetify palettes, the settings grid and the order it lists them in are all
  derived from that table, so adding a theme is adding an entry and nothing
  else. A theme is a *preset* — it can also name the `backdrop` it was drawn for
  (mode, a picture in `public/backgrounds/`, blur, tint), which is written onto
  the `ui` store the moment it is picked and is the user's to move afterwards.
  What a theme leaves out it leaves alone, so a change of colour never wipes a
  picture they chose themselves.
- **A TV's GPU is the budget, not its CPU.** Profiling the set showed paint and
  raster taking essentially the whole frame while style, layout and script
  together stayed under a tenth of it — so the thing to count on a new screen is
  blurred and animated *area*, not components or renders. Two rules follow.
  `backdrop-filter` is a frame-buffer readback: it is affordable once on the
  chrome, never per-item in a list (twenty rating badges cost a quarter of the
  frame rate for an effect invisible at 43x20). And anything mounted in bulk
  wants `content-visibility: auto` with a `contain-intrinsic-size` — it is worth
  more than everything else here put together (2.2x on the browse pages), and
  the reserved size has to be right or the scrollbar jumps. It saves the paint and
  not the building, so a list that can be thousands long is drawn as it is
  scrolled as well (`LibraryBrowser`). The effects that
  can't be made cheap sit behind `settings.reduceEffects` instead, which is one
  class on `<html>` and one block in `assets/css/layers.css` — put new ones
  there rather than teaching a component about the setting. `bun run check:perf`
  holds the shape of it; the numbers are in that script's header.
- **While a film plays on Android the page asks for no frames at all.** A
  `requestAnimationFrame` loop is handed a frame sixty times a second whether or
  not anything changed, and a WebView's frame is the app's window drawn again
  over the picture. The player had one for its whole life, for a seek bar that
  moves a quarter of a pixel a second: now the clock there is a 50 ms timer, and
  the bar steps a four-thousandth of the film at a time everywhere. The loop is
  left where mpv has a window to be kept on its box. To see it, trace
  `devtools.timeline` with the controls away and count `Commit`: it is zero.
- **On Android the process is the app, and it gets exactly one `run()`.** wry
  starts the Rust side from a `ProcessLifecycleOwner` observer that ignores being
  added a second time, so a `finish()`ed activity in a process Android kept alive
  meant the next launch attached a fresh activity to an event loop whose webview
  was gone — an abort, reported as "I closed it and opened it again and it just
  crashed". So BACK at the root calls `moveTaskToBack(true)`, and `onDestroy`
  kills the process whenever the activity is genuinely finishing: `run()` binds
  port 3030 and opens a librqbit session, and a cold start is the only state it
  is written for. Nothing in `MainActivity` may call `finish()`. BACK itself is
  answered on `OnBackPressedDispatcher` rather than `onKeyDown`, because
  predictive back (declared in the manifest, and unconditional from API 35) never
  calls the latter. And BACK reaches the page through **tauri's `back-button`
  event**, which `plugins/dpad.client.ts` registers a listener for: tauri's own
  `AppPlugin` holds the top of that dispatcher and, with no listener, pops the
  WebView's history itself whenever it can — so a film with the subtitle panel
  open was left rather than the panel closed, and `MainActivity`'s own callback
  was never asked. With the listener every press is the page's `back()` to
  answer; the bridge's `leave()` is how it backgrounds the app at the root.
  `bun run check:dpad` covers all of it.
- The engine runs *inside* the app process, so on Android "the user opened
  another app" means "the download stopped": the process is cached and then
  frozen. `DownloadService` (`gen/android/.../Downloads.kt`) is the foreground
  service that exempts it, started from `MainActivity`'s `onResume`/`onPause` —
  `onPause` because API 31+ refuses a promotion to foreground once the app is
  gone. It polls the engine's HTTP API rather than trusting anything the page
  pushes, because a webview off screen has its timers throttled to a crawl.
- *Only download on Wi-Fi* (`settings.wifiOnly`) is enforced in the downloads
  store, not in Kotlin: `planNetwork` pauses background torrents and starts back
  exactly the ones it paused, never one the user paused, and never the film being
  watched. Whether the network is metered can only come from Android
  (`navigator.connection` can't tell) — `metered()` on the `VenticScreen` bridge,
  so `meteredNetwork()` is `null` everywhere else and the setting hides itself.
  Nothing resumes while the app is closed: with no download running there is no
  foreground service, so the process is frozen.
- A **release** from a source is a torrent *or* a plain `url` (that's what a
  debrid addon returns). `Release.url` set means no engine, no disk and no
  swarm: `startTorrent` returns it as `Started.url`, `watch.vue` plays it
  directly, and `pickBest` exempts it from the seeder check and the disk
  budget. Anything that assumes a hash needs a `t.url` branch.
- **A film the user already owns rides that same `url` path, and nothing scans
  for it.** `LocalFileButton.vue` opens the OS file picker on a title you have
  already found and files the path under its progress key (`ventic.local`);
  `startTorrent`'s `local` option then returns it exactly as it returns a debrid
  link. That is the whole feature — there is deliberately no folder to configure,
  no filename parser and no title matcher, because the user did the matching and
  a scanner is the part that generates the bug reports. Progress, history,
  favourites and the watchlist need no code at all: they are keyed on
  `titleKey`, not on a torrent. Desktop only — mpv opens a path and the
  webview's `<video>` cannot.
- **Live TV is the same `url` path with a different list in front of it.** A
  channel is a name and a URL (`app/utils/iptv.ts`), so playing one is
  `/watch?url=…&live=1` — no engine, no disk, no swarm, and not a line of the
  player changed beyond a `live` flag that swaps the wall clock for a LIVE dot
  (the bar is left alone: a live HLS really does have a seekable window, which
  is a DVR and not a bug). The list is an **M3U playlist**, because that is what
  both halves of the world speak — a public channel index publishes one, every
  IPTV subscription hands one out. An **Xtream login** (server, username,
  password — how most subscriptions actually arrive) is stored as its
  `player_api.php?username=…&password=…` URL in the *same* list, and
  `fetchChannels` takes the JSON route for it (`isXtream`): nothing past that
  can tell the two apart. It reads the API rather than the panel's own
  `get.php` M3U because that file carries every film and episode too — on a
  large subscription 31 MB and ~160k "channels" against 6 MB and 20k, 5x slower
  to load — and because a wrong password or an expired account is an HTTP 200
  that only `user_info` can tell from an empty list. A pasted `get.php` still
  loads as an M3U. The one thing it cost is a dependency: a playlist
  host is somebody's panel and sends no `Access-Control-Allow-Origin`, so that
  fetch goes through `tauri-plugin-http`, where CORS does not apply. The streams
  never do — mpv and ExoPlayer open the channel URL themselves, which is why
  `media3-exoplayer-hls` is in the Android gradle file: without it
  `DefaultMediaSourceFactory` cannot read an `.m3u8`, and every channel fails
  there and nowhere else. `ventic.playlists` is in `backup.ts`'s `SECRET` set —
  an Xtream URL carries the account's password. That is also why no error may
  print an address: plugin-http words a dead host as `error sending request for
  url (…)`, login and all, and a debrid addon's URL is its user's key. A request
  to a server of the user's own goes through `plainly` (`utils/plainly.ts`),
  which says it in a sentence and names the host alone. And the Sources line holds
  here too: no default playlist, no bundled index, no link to one anywhere in
  the repo. Deliberately absent, each a project rather than a function: EPG
  (XMLTV) and a guide, catch-up and DVR, and Xtream's VOD and series
  libraries. `bun run check:iptv` holds both parsers and those two invisible
  seams.
- **Channel up and down walk the list Live TV was showing.** The page leaves it
  on `ui.lineup` as it is left (filtered, favourites first, and a copy: starring
  a channel from the player reorders the live one under the next press), the
  route carries which row this is (`ch`, since a playlist repeats names *and*
  addresses), and the player emits `tune` for `watch.vue` to `replace` the route.
  A channel is another URL, so it is another player, as the next episode is.
  `zap` opens a channel only once the presses stop: many subscriptions allow
  one stream at a time. It is read before the player's `started` check, because
  a channel that won't open is the one to step past. On a television up and down
  are the channel while nothing in the bar has focus, and OK opens the bar; for a
  film down still does.
- **Casting is the `url` path pointed sideways.** "Play this on the TV" sends a
  *URL*, never a torrent, so the receiving device plays it exactly as it plays a
  debrid link or a live channel — `?url=` in `watch.vue`, not a line of the
  player changed — and the film is not fetched twice, which is the whole point
  on a box with 8 GB of storage. Where those bytes come from is `cast_share` in
  `src-tauri/src/cast.rs`: a **second, read-only** librqbit HTTP API on
  `0.0.0.0:3231` over the same session. The real API stays on `127.0.0.1:3030` —
  it can add and delete torrents, and `read_only: true` is what makes the LAN
  copy safe to expose at all. A film picked off this disk goes out the same
  door: `cast_share` is handed its path and the mirror serves that one file at
  `/upnp/file/<name>` (`/upnp` is where librqbit nests the one router of ours it
  takes), and the request never names a path — so the LAN reaches the file being
  cast and nothing else on the disk. `cast_share` is `async` for one reason and it is
  not that it awaits: a dualstack listener registers with tokio's reactor as it
  binds and *panics* without one, and tauri runs a sync command on the main
  thread. The receiver (`cast_receive`, port 3232) is a two-route axum server —
  axum was already compiled, it is librqbit's own — guarded by a pairing code
  the receiving screen shows, because a television anyone on the Wi-Fi can
  interrupt is not one anybody wants. That code is *the household's*: minted as
  four digits when receiving is switched on, editable to a number somebody can
  remember, and switchable off entirely (`castAsk`) for a front room where
  reading digits off the TV is the only friction left. Off is never a default
  and never an accident — an empty box while `castAsk` is on takes the listener
  *down* rather than opening it, because Rust reads an empty code as "asks for
  none", and `castCode` is SECRET so a restored backup arrives without one.
  Discovery is a /24 sweep from TypeScript
  through `tauri-plugin-http` (no mDNS, no multicast, and the address field is
  the fallback), and the whole sending half lives in `app/utils/cast.ts` where
  `bun run check:cast` can reach it. That sweep must stop before a film is
  handed over: 253 probes in flight are 253 connections competing with the one
  the other device is opening to pull the film, which showed up as a television
  that spun for ever unless you waited for the list to fill first. Two seams no compiler sees: a film
  that is cast has to be *lent* (`downloads.lend()`, given back by
  `downloads.giveBack()` at every end of a cast), or leaving the player - or the
  next film played on this screen - pauses the torrent the other device is
  reading from, or deletes a stream under it; and `Downloads.kt` polls port 3231
  so a finished film being cast still counts as work — without it Android
  freezes the process and the stream stops. A third seam is nobody's code
  at all: 3231 is an **inbound** port on the *sending* machine, and a desktop
  firewall drops the receiver's request without a word — Windows and macOS ask
  at bind time, Linux just drops it. That is what `reachable` in cast.rs is for:
  the receiver opens a TCP connection to the film's own URL before it emits
  anything and answers **502** when it can't, so the complaint lands in the cast
  dialog on the machine that has the firewall, naming the port, instead of on a
  television across the room blaming a link that was never the problem. Nothing
  here opens that port and nothing should — but `cast_firewall_hint` writes the
  line out (`sudo ufw allow from <this subnet> to any port 3231 proto tcp`, or
  the rich-rule equivalent where `firewall-cmd` is installed) and the dialog
  shows it with a copy button, because a rule nobody can remember the syntax of
  is a rule nobody adds. Running it stays the user's to do, and 3232 is the one
  to open for that desktop to *receive* a cast. That hint is Linux's alone:
  Windows and macOS put a dialog up at bind time, and Android has no firewall to
  be caught by — which is also why casting only ever fails in one direction.
  A picture the receiver can't decode is turned away the same way, with **415**:
  the receiving page hands `cast_receive` the codecs Android has no decoder for
  (`cannotDecode`, by mpv's names), the sender sends the one its own mpv is
  decoding, and an empty or unknown codec is never refused. Let through, an AV1
  release played on the test TV as sound over black.
  Stopping is its own route (`POST /ventic/stop`, `cast://stop`) rather than a
  flag on a play: the mirror goes down a moment after Stop is pressed, so a
  receiver that never heard it plays on until the buffer runs dry and then
  blames the network. And the position handed over comes off the **player**, not
  `library.resumeAt` — the stored resume point is only written on a pause or on
  the way out, and is thrown away under a minute, so a film cast twenty minutes
  in and never paused started the television from the top. `ventic.castCode` and `ventic.castTarget` are in `backup.ts`'s
  `SECRET` set. LAN only and opt-in; there is no relay, no NAT traversal and no
  account, for the same reason the library has none.
- **A television with no Ventic is the same cast in another language.** Most sets
  carry a DLNA renderer, a player that opens a URL when told to, so
  `CastDevice.tv` marks one and `castFilm`/`stopCast` branch on it. Sending only:
  nothing is announced on the network and there is no library to browse, which is
  what a media server is and this isn't. `src-tauri/src/dlna.rs` finds sets,
  carries the requests and serves the film; `utils/dlna.ts` is the conversation;
  `stores/television.ts` asks how it is going every three seconds, because a set
  reports nothing — not where it is, not that it was stopped — and that store is
  what records progress and takes the film off the network at the end. What isn't
  obvious, each found against a real renderer (Macast) rather than the spec: the
  search asks every address on the /24 as well as the multicast group, since a
  default-deny firewall drops the answers to the group; it does so from several
  sockets, or packets for addresses nobody has fill one and a 1 s search takes 7;
  `MX` goes in every question, or some stop answering anybody. `PLAYING` is said
  by plenty before the file is open and in front of a closed firewall, so a cast
  counts only once the set has come for the film (`dlna_asked`) and the seek to
  the resume point is checked rather than believed (`resumeAt`). The film goes out
  through `/upnp/tv/<key>/film.<ext>` rather than librqbit's stream, because a set
  chooses its decoder by the MIME type — the name *it* lists for one
  (`mimeFor`) — and by DLNA headers, reads subtitles off a second URL with the
  delay already in the times, and often can't open https, so a link is passed
  through. Requests to a set don't use `tauri-plugin-http`, which insists on an
  `Origin`. `bun run check:cast` has a set made of strings and
  `cargo test --lib dlna` the serving; no real television has been tried yet.
- **`local_ip()` steps back from a tunnel.** The address the internet is reached
  by is the VPN's while one is up, and casting then searched the VPN's network and
  put its address in the phone's QR code. `home_ip` in cast.rs takes the home
  network's instead, and only then: with no tunnel the routing table is right.
- **Serving a film holds the machine awake, not the screen** (`awake::serving`,
  called by `cast_share`). The player was what kept it up, and a cast closes the
  player — so a laptop left alone went to sleep and the television stopped.
- **A phone is the keyboard a remote isn't, and the cast receiver serves it.**
  Onboarding is "type a URL", which is the one thing a d-pad is worst at. So
  *Settings → Use your phone* shows a QR code and the receiver (`cast_receive`,
  3232) answers `GET /` with `src-tauri/src/cast_setup.html` — one static file
  carrying its own CSS and script, because the phone that scans that code has
  this device and nothing else to fetch from: no bundle, no font, no CDN, and no
  catalog either, which is why that page alone is English. What it posts back to
  `/ventic/setup` is checked against the pairing code in Rust, staged on
  `ui.pending`, and kept only if `SetupDialog` is answered — the same rule a
  `ventic://` link is held to, and the reason a source, an M3U playlist, an
  Xtream login and a WebDAV folder all travel as one `CastSetup` with a `kind`
  rather than as four routes. Two seams follow. The port is open only while that
  screen is up: `ui.pairing` is the one thing that starts the receiver without
  `castReceive`, and a device already receiving keeps the code it already
  answers to, because minting a second one would refuse a cast arriving at that
  moment. And the dialog is mounted by the *settings layout*, not by a page, so
  both things that stage an address land on the one place that asks.
  `bun run check:cast` holds the four kinds across the form and Rust, the code
  check, and that nothing but that dialog writes what arrived.
- **The library is local, and the sync has no server of ours in it.** There is
  no account and no third-party service: `stores/library.ts` writes five
  localStorage maps, `app/utils/backup.ts` turns every `ventic.` key into one
  file, and `app/utils/sync.ts` leaves that file somewhere the *user* already
  has. Trakt used to be the second copy and was taken out when it stopped being
  free — don't reintroduce a scrobbler or a "connect an account" button on the
  way to something else.
- **A list from IMDb or Letterboxd comes in as a file, once.** That is the line
  above and not a way round it: no account, no scrobbling back. `utils/import.ts`
  reads the CSV or the zip by its column *names* (both sites have moved theirs)
  and asks TMDB which title each row is, by IMDb id or by a title and year that
  match exactly - anything less is listed for the user, because a film marked
  watched that never was is worse than one left out. It goes in through
  `library.bring`, which only ever adds: what this library already says about a
  title was done here, and is right. Dates come from the file, so History isn't a
  thousand films watched tonight. `roomFor` asks localStorage for the space first,
  since a map that no longer fits is right on screen and gone after a restart.
  `bun run check:import` holds it; `--live` asks the real TMDB.
- **The sync is the backup file, fetched before it is written and merged rather
  than assigned.** That is the whole difference between the two: a restore is
  "this file wins", a sync is two devices that were both used. Three things make
  it converge and none of them are obvious. Entries merge **one at a time** by
  the timestamp they already carried (`progress.at`, and a favourite's value
  *is* its timestamp), so a film watched on the laptop and an episode watched on
  the TV both survive. A deletion is an **absence**, which is indistinguishable
  from an entry the other device added — so `ventic.deleted` records one, and
  without it unfavouriting a film means the other screen hands it straight back,
  for ever; `library.ts` writes those through `forget()` at every delete
  including `clear()`, under names that have to match the localStorage key
  suffixes `mergeKeys` looks them up by. And a single value (a theme, a subtitle
  size) has no timestamp, so it is a **three-way** merge against
  `config.base` — where both sides moved, the *file* wins, not because it is
  righter but because "mine wins" leaves two screens pushing their own version
  at each other for ever. `bun run check:sync` holds all of it.
- **What syncs is three switches, and preferences is off.** `groupOf` in
  `sync.ts` is the whole table: watch state, sources, and everything else as the
  catch-all — so a preference added tomorrow syncs the day it is written, the
  same bargain `backup.ts` makes. A subtitle size that suits a laptop is the
  wrong one across a living room, which is why that group ships off. `NEVER` is
  the harder rule: a key naming *this* machine (`cached`, `local`,
  `downloadDir`, `ground`, `castName`) never travels whatever is switched on,
  and credentials never reach `sync.ts` at all because `makeBackup` drops the
  SECRET set first — which is also what stops the sync syncing its own password.
  The one exception is `SYNCED` in `backup.ts`: the subtitle providers' API keys
  ride with Sources, because a key typed once on the laptop is the alternative
  to typing forty characters with a remote. The sync asks for them by name
  (`makeBackup(…, true)`, `readBackup(…, true)`); a backup file never has them.
  A group a device has switched **off** is neither read nor written: the file
  keeps what another device put there, or a laptop with Preferences off would
  quietly wipe two other screens' settings.
- **The transport is a `PUT` and a `GET` against an address the user types**,
  which is WebDAV — what a Nextcloud, an ownCloud, a NAS, a hosted drive or an
  `rclone serve` all hand out, with no OAuth client to register, no review to
  pass and no per-user cap. The same line the source list holds: no default
  address, no bundled provider, no link to one. Dropbox and Google Drive are not
  more code, they are an app registration and a scope review — Drive's
  `drive.appdata` is a *sensitive* scope, so an unverified build is capped at
  100 testers — and the day one exists it is a second `pull`/`push` pair under
  the same merge and nothing else changes. It goes through
  `tauri-plugin-http` for the reason `iptv.ts` does: somebody's own server sends
  no CORS header.
- **A pull has to be made visible in a page that is already running.** Every
  store read its localStorage ref once at setup, and the browser fires `storage`
  only for *other* documents — so `write()` in `stores/sync.ts` dispatches the
  `StorageEvent` itself, which is exactly what VueUse's `useStorage` does for its
  own writes. That is what lets the merge know no store's name. `plugins/
  sync.client.ts` decides *when*: at boot, every five minutes, on leaving the
  player — the one moment another screen is actually waiting for — and on
  `visibilitychange` in **both** directions. Both, because `run()` is one round
  trip: going away is the last chance to send anything (Android freezes the
  process, and the timer with it), and coming back is a device that has missed
  every tick since it was put down, which is exactly the case the feature is
  for.
- **A profile is a suffix on a key, so the library everyone already had is the
  default profile.** `scoped('ventic.progress')` (`app/utils/profiles.ts`) is
  the bare key for the default profile and `ventic.progress@<id>` for any other:
  nothing was migrated, and an older build still finds the library where it
  left it. Each store decides per key — watch state and matters of taste go
  through `scoped()`, what describes the machine (sources, playlists, engine,
  storage, casting, `uiScale`) does not, because a child's profile with its own
  source list is a way round every control. Switching is a reload, like a
  restore, and `ACTIVE` is read once, before any store exists. The registry
  (`ventic.profiles`) syncs entry by entry with the library; a deleted profile
  stays in it as `gone` so another screen can't hand it back, `mergeKeys` drops
  its keys from both sides, and each profile's maps merge against its own
  `deleted@<id>`. **Parental controls are decided in one place**,
  `middleware/profile.global.ts`, which every route passes — a cast and a deep
  link included: a rating ceiling on TMDB's US scale (bounded *below* too, since
  TMDB files "NR" under the mildest rating), a daily watch time the player spends
  while `started && !paused` and leaves the film when it runs out (a native mpv
  window can't be drawn over), and no Live TV, Downloads or Settings. Browse
  pages ask TMDB for the ceiling (`discoverParams`); search, recommendations and
  filmographies are checked a title at a time (`allowedOnly`, cached by
  `ratingOf`), which `useMediaFeed` skips only for a request already carrying
  `certification.lte`. One household PIN, salted and hashed, travels with the
  profiles in backups and sync — a child's profile arriving without one would be
  guarded by nothing. A launch opens whichever profile was open last, a
  grown-up's included — the picker and its PIN on every start were a chore for
  the owner, so locking a child out of the grown-up's library is switching to
  the child's profile before handing the remote over. NSFW anime is a keyword exclusion
  (`NSFW_KEYWORDS`) on discover/tv, off unless a grown-up's profile asks; `ecchi`
  is deliberately not in it (Fairy Tail has it). `bun run check:profiles` holds
  the rules and the seams.
- Go through the store for watch state anyway: `record`, `finish`, `setWatched`,
  `toggleFavourite`, `toggleWatchlist` own the rules about what counts as
  watched. Don't write `progress`/`favourites`/`watchlist` from a component.
- Favourites and the watchlist are two localStorage keys sharing one `toggle`
  that takes the list name. Neither is capped and nothing gates either button.
- `app/utils/backup.ts` carries every `ventic.` localStorage key by design, so a
  new preference is in the backup the day it's added. A key holding a
  credential must go in its `SECRET` set.
- **On Android the backup goes in the shared Downloads, and only the install that
  wrote it may read it back.** Tauri's documents folder there is
  `getExternalFilesDir`, which an uninstall deletes: until 0.9.0 *Save a backup*
  before reinstalling lost the backup with the library. `saveBackup` in
  `MainActivity.kt` writes `Download/Ventic/ventic-backup.json` through MediaStore
  (a path and `WRITE_EXTERNAL_STORAGE` before Android 10). From Android 10 the
  file outlives the install but not its ownership, so after a reinstall
  `savedBackup` answers "missing" and Restore opens a file picker instead. A
  television has one only if the user installed a file manager: `canPickBackup`
  asks, and about JSON, since a TV's photo picker claims `*/*` and then can't.
  `check:android-downloads` holds the seam.
- **Ko-fi has no read API**, so the supporter list is `supporters.json` at the
  repo root, read live off `raw.githubusercontent` by *Settings → Support*
  (`app/utils/supporters.ts`). Edit that file on GitHub to thank someone — it
  needs no release, and the app never talks to ko-fi.com. The parser drops
  anything it can't read rather than failing the page, because a hand-edited
  file reaches users before any build does; `bun run check:supporters` holds
  that. Ko-fi's only machine-readable output is a webhook, and there is no
  server to receive one.
- **The updater is opt-in per install, and the default is no.** Two separate
  questions, answered in two places. *Is there a newer one* is
  `app/utils/updates.ts`: the GitHub API, which every build can reach — the
  release file the updater itself reads redirects to a host that sends no CORS
  header at all, so a webview can't fetch it. *May this copy replace itself* is
  `can_self_update` in `lib.rs`, and it says yes only to a bundle the tauri
  bundler packaged (AppImage with `$APPIMAGE` set, .msi, NSIS, .app). A `.deb`,
  an `.rpm`, an AUR or Nix build and a bare `cargo build` all get no — dpkg and
  rpm hold a hash of every file they own, and an unrecognised bundle falls
  through the plugin's *AppImage* path, which renames the binary away and writes
  over it. Everything else in the panel follows from that bool; don't add a
  platform check beside it.
- **Android is the third answer, and it isn't the updater plugin.** No app may
  overwrite its own package there — it can only download an APK and ask the
  system installer to take it, which is one confirmation away from the same
  thing. That is `installUpdate`/`updateProgress` on the `VenticScreen` bridge
  (DownloadManager, then an `ACTION_VIEW` through the FileProvider), so the
  store's `canUpdate` — not `capable` — is what the panel asks, and `install()`
  picks the path. The safety is Android's own: it replaces a package only with
  one signed by the same key, and keeps the library when it does. `bun run
  check:updates` holds that bridge seam, which no compiler sees. Anyone who has
  to fetch a build by hand (a `.deb`, an AUR build, a browser) goes to
  `DOWNLOAD_URL`, the project's own page — the GitHub release is six files with
  no word on which one this machine wants.
- **Google Play is a fourth answer, and one APK has to serve both.** The same
  build ships to the store and to `ventic.tv`, so which update route a copy takes
  is decided at *runtime*: `installer()` on the `VenticScreen` bridge asks Android
  who installed this package, and `com.android.vending` is Play. That copy is
  pointed at its listing (`openStore()` — an intent, because `market://` means
  nothing to a webview) and never fetches an APK, for two independent reasons.
  Play forbids an app it distributes from updating itself by any other route, and
  it *couldn't* anyway: Play re-signs what it ships, so our package carries the
  wrong key and Android refuses it — after the whole download, at the last
  screen, with "App not installed" and no reason. `canInstallApk()` is the gate
  every caller goes through; Kotlin refuses one too, which is unreachable from
  our own UI and is there so a policy review can read the rule without unpacking
  the JS bundle. In the store it is the `play` computed, deliberately left *out*
  of `canUpdate`: this is the `.deb` case and not the Android one — Play has
  probably updated the app already, so the badge stays, nothing interrupts, and
  all the panel changes is where its button points. That same re-signing is why
  nobody can move between the two installs without uninstalling, which takes the
  library with it — send them to `backup.ts` first. `bun run build:play` makes
  the `.aab` Play wants (it has not taken an APK for a new app in years) and
  wants the *upload* key in `ANDROID_KEYSTORE_PATH`; `check:updates` holds the
  bridge seam and the gate. **The bundle is one permission short of the APK**,
  which is why it is a second Gradle run and not `--aab` on the first: Play
  refuses an upload that so much as *asks* for `REQUEST_INSTALL_PACKAGES`
  (its permitted core purposes are a fixed list, and "updates itself" is on
  none of them), whatever the runtime gate does. `build:play` sets
  `ORG_GRADLE_PROJECT_venticPlay`, and `build.gradle.kts` answers the manifest's
  `${installPermission}` placeholder with INTERNET — asked for twice, which is
  legal and already granted, so the bundle gains nothing and loses the one Play
  objects to. Play's other demand is a console
  form rather than code: any `FOREGROUND_SERVICE_*` permission has to be
  declared under *App content → Foreground service permissions*, with a video
  of a download continuing off screen. That one is `DownloadService`'s and
  stays.
- **Play's TV review looks at the launcher art, and the art is generated.** 0.8.0
  came back "No full-size app banner and/or icon": a banner without the app's
  name in it fails TV-BN, and one that doesn't fill its frame — or a store icon
  with transparent corners for Play's background to show through — reads as
  not full-size. So the banner (`res/drawable-xhdpi/tv_banner.png`, and the
  listing's 1280×720 `docs/media/play/tv-banner.png`) is a render of
  `src-tauri/icons/tv-banner.svg`, the listing's 512px `docs/media/play/icon.png`
  one of `play-icon.svg`, all opaque. `bun run logo` reads
  `src-tauri/icons/icon.json` rather than the logo itself because handed the
  logo, tauri stretches the whole round thing across the adaptive icon's 108dp
  layer over white and every launcher mask crops the V; the manifest gives it
  `android-foreground.svg` (the mark inside the safe zone) and `#333` behind
  it. A new logo is those three SVGs too, not only `public/logo.svg`.
- **Two bundles are rewritten after they are signed, and the manifest has to be
  told.** `scripts/build/linux/appimage.ts` strips libwayland and repacks the
  AppImage, and SignPath returns the Windows installers with a certificate
  embedded — both *after* tauri-action has put a signature for the original
  bytes into `latest.json`, so the release ships artifacts the updater refuses
  with `signature verification failed`, and nothing about the release looks
  wrong. Whoever rewrites a bundle signs it again in its own job and hands the
  `.sig` over as a workflow artifact; a separate `updater` job
  (`scripts/build/updater-signature.ts`) puts those signatures in the manifest —
  separate because every desktop runner read-modify-writes `latest.json`, and a
  patch from inside the Linux or Windows job is overwritten by whichever
  finishes last. Entries are matched by the file each one already *signs* —
  read out of minisign's trusted comment — because each bundle is in there twice
  (`windows-x86_64` and `windows-x86_64-nsis` are one file) and the `url` cannot
  say which: tauri-action writes GitHub's API asset id there, never a name.
  `bun run check:signing` holds the seam against a real signature.
- **Windows is signed by SignPath, and nothing in this repo can sign anything.**
  The certificate is the SignPath Foundation's, the private key lives on their
  HSM, and the installers are signed because SignPath *fetches them from GitHub*
  and can therefore attest which workflow run built them — so the release
  workflow uploads them with `actions/upload-artifact` and hands over an
  artifact id, and a `bundle.windows.signCommand` in tauri.conf.json would not
  work (no origin to verify, and one approval per artifact). The policy slug is
  `release-signing`, overridable with a `SIGNPATH_SIGNING_POLICY` repo variable
  for rehearsing against `test-signing` — whose certificate no machine trusts,
  so a draft built with it is for deleting, never publishing. Skipped whole
  without `SIGNPATH_API_TOKEN`, like every other signature here. The artifact
  configuration in SignPath (`installers`) describes upload-artifact's *zip*,
  which is why the two bundles are staged flat first.
- Cargo resolves `[target.'cfg(…)'.dependencies]` against the **target triple
  only**. Tauri's `desktop`/`mobile` cfgs are emitted by `tauri-build` and work
  in `#[cfg(…)]` but not there — a dep gated on `cfg(desktop)` is silently never
  linked. Spell the triples out (see `tauri-plugin-single-instance`).
- `tauri_plugin_single_instance` must be the **first** plugin registered, or a
  second launch won't forward its deep link to the running app.
- **A white screen is a bug report with nothing in it.** The bundle is built for
  Chrome 111 (Vite's default target, and Vuetify calls `Array.prototype.toSorted`
  besides), so a webview older than that can't parse it — and a script that never
  parses paints nothing, leaving the activity window behind the transparent
  webview. `app/boot-diagnostics.js` is inlined into the head by `nuxt.config.ts`
  to answer that: it is ES5 with no bundler anywhere near it *because* it has to
  run where the app couldn't. It shows *two* screens, because a slow start and a
  dead one look identical: "Starting…" with a moving ellipsis at 2.5s, and the
  full diagnostic at 12s (or 1.2s after an error) — and only ever while `#__nuxt`
  is still empty. The moving ellipsis is the diagnostic, not the decoration: it
  separates "the webview runs our code and the bundle is slow" from "nothing here
  runs at all", which is the one thing a photograph of a dark screen can't say.
  Every error also lands on `window.__venticBoot` for adb and devtools. Keep
  `NEEDS` in it honest if the build target ever moves.
- **One colour, four files, none of which can import the other three.** Three
  layers can be seen before the page paints anything — the native window, the
  webview, and `html` before a stylesheet lands — and left alone all three are
  white. That was two visible white flashes on Windows (the Win32 window, then
  WebView2) and the platform's own colour on Android. `GROUND` in
  `app/theme/themes.ts` is the default theme's background and the only place it
  is worked out; `tauri.conf.json` (`backgroundColor`, which tauri hands to both
  the window and WebView2), `res/values/colors.xml` and the head `<style>` in
  `nuxt.config.ts` all have to say the same thing, and `bun run check:boot`
  asserts they do. The static colour is only right for the *default* theme, so
  `utils/ground.ts` writes whatever is actually on screen to `ventic.ground` and
  the boot script puts it back before the first frame — otherwise a light theme
  just trades a white flash for a dark one. Set it on `html` and never on `body`:
  body's background belongs to the theme in the `app` layer, and an unlayered
  rule would beat every layer for good.

- **Every string on screen is `$t('the English text')`, and nothing else.** The
  key *is* the English sentence, so `en.ts` maps each key to itself and English
  can never drift from the source. Write the call and run `bun run i18n`: it
  scans `app/**` and rewrites `i18n/locales/<code>.ts` for all 72 languages,
  filling the new ones with `TODO_TRANSLATION: <key>` for an AI pass to
  replace. There is nothing to import (`$t` is auto-imported from
  `app/utils/i18n.ts` in script and injected by vue-i18n into every template)
  and nothing to name — no `<i18n>` blocks, no local scopes, one catalog per
  language. `bun run check:i18n` fails when the catalogs are behind the source.
  Only string literals are scanned; `$t(name)` can't be.
- A `TODO_TRANSLATION:` value is stripped at runtime (`i18n/i18n.config.ts`), so
  an unfinished language renders as English line by line rather than showing the
  marker. That same file swaps in a **flat message resolver** — keys are
  sentences and contain full stops, which vue-i18n would otherwise walk as a
  path — falling back to a path walk for the one nested thing in a catalog,
  Vuetify's own `$vuetify` object.
- **An options table built at module load can't call `$t` yet**, so its labels
  are functions: `SECTIONS`, `FILTERS`, `LAYOUTS`, `BACKDROP_MODES`,
  `TORRENT_STATUS`, `MENU_TITLES` and `LEVELS` all hold `title: () => $t('…')`
  and are called at the point of use. Inside a component, a plain `computed` is
  enough.
- **The language picker's flags are the only icons that aren't `@mdi/js`.** A
  country flag emoji is two regional indicator letters — Windows ships no glyph
  for the pair and a TV draws "SI" — so they are Twemoji pictures, drawn by
  `LangFlag.vue`. `flag()` in `scripts/flag.ts` derives the icon name from the
  locale's `language` tag with `Intl`, so nothing is hand-kept but ICU's
  Türkiye/Turkey rename; nuxt.config maps it over the locale list at build
  time (`flags`) and writes the 72 SVGs into `virtual:flags`, a module of its
  own that the first flag on screen imports. It was `@nuxt/icon` until that
  plugin turned out to be 111 KB parsed at every launch — its runtime, a SHA-256
  and every flag — for a picture two screens deep in Settings. Nothing is ever
  fetched from a network: a `tauri://` origin has no promise of one.
- **The language list is TMDB's**, regenerated by `bun run i18n:locales` into
  `i18n/i18n.locales.json` — the single source of truth shared by
  `nuxt.config.ts` and both scripts. It folds TMDB's 144 regional tags to one
  entry per language, because 22 flavours of English is a metadata distinction
  and not a UI one; `Intl` answers which region represents a language, what it
  is called in itself, and which four are right-to-left, so no table of language
  names is hand-kept. The full tag survives as `language` and is what `tmdb()`
  asks for, so film data arrives in the reader's language.
- **Android's ICU can't name most languages, so the catalogs do.** Its WebView
  (Chrome 156) has display names for 78 of the 216 a full ICU does, the same 78
  in every UI language, so `Intl.DisplayNames` answers nothing for Bosnian,
  Welsh or Kurdish there — ten of the app's own UI languages among them.
  `SPARE_NAMES` in `utils/subtitles.ts` is each of those a subtitle provider or
  Settings → Subtitles can show, as a `$t` key whose value in every catalog is
  what a full ICU calls it in that language: fill new ones from node (V8, which
  lowercases as the WebView does — bun's JSC capitalises "Alemán"), and by hand
  where CLDR has none. `langName` asks the ICU, then that table, then English —
  never stopping at a bare code — and `englishName` is the same in English, for
  SubSource's names and the language picker. `check:subtitles` runs it against
  an ICU trimmed to exactly what the devices lacked, so a new UI or provider
  language the WebView can't name fails there.
- **A counted phrase is one key with a pipe** - `$t('{count} episode |
  {count} episodes', { count })` - and each catalog writes as many forms as its language
  has, in the order `i18n/plurals.ts` numbers them (four in Slovenian, one with
  no pipe in Japanese). The table is hand-written because a television's trimmed
  ICU has no `Intl.PluralRules` for half of them; `check:i18n` holds it against
  a full one, and holds every catalog to the number of forms it owes.
- **The saved language goes in before the first page, not from `app.vue`.**
  `plugins/00.locale.client.ts` awaits the catalog and has to stay the first
  plugin by name: anything that asks TMDB for something before it asks in
  English, and nothing asks twice, so Home's first rows were English until the
  app was closed.
- **TMDB answers a missing translation with an empty string, never with
  English.** `withEnglish` in `utils/tmdb.ts` makes the second, `en-US` request,
  only when something came back empty and never in English; titles, seasons,
  episodes and collections go through it. Two more things it never translates
  are ours to: a title's status (`statusText`) and the "Season 2" / "Episode 5"
  it invents for the unnamed (`seasonName`, `toEpisode`). The text may then be
  in another language than the page, hence `dir="auto"` on every summary.
- **No language in the URL** (`strategy: 'no_prefix'`), so a path is just a
  path and `setLocale` swaps the catalog in place without navigating. Prefixed
  routes are for crawlers and shareable localised links; a bundle behind a Tauri
  webview has neither, and the one thing they did buy was a Back button that
  undid a language switch — every history entry named a language, so stepping
  back past the switch switched it back. The `localePath()` calls and
  `useRouteBaseName()` are left in place: they are the identity today and are
  what would make putting the prefix back a config change. Scripts and
  templates both call the auto-imported `localePath()` from `app/utils/i18n.ts`
  rather than the module's `$localePath` — that one is typed for route *names*,
  and the wrapper is the single place that hands it a path. The choice is
  remembered in `ventic.locale` and restored in `app.vue` — not in this module's
  cookie, which a `tauri://` origin does not reliably keep, and which no backup
  would carry.
- **A settings section is a page, not a branch.** Every section under
  *Settings* is a route (`pages/settings/<value>.vue`, and Appearance's three
  tabs one level further down), so Back walks them and a reload comes back to
  the one that was open. `SECTIONS` in the settings store is still the whole
  registry — a `value` is the route segment, so adding a section is an entry
  there plus the page file. `pages/settings.vue` is the shell that holds the
  heading and `<nuxt-page>`; `pages/settings/index.vue` only redirects to the
  first section, because a section with two URLs is a section with none.
- **The settings search reads the pages, not a list.** `utils/settings-search.ts`
  loads `pages/settings/**` as raw source (a lazy `import.meta.glob`, fetched on
  the first search) and makes every `<settings-section>` a result, found by the
  `$t` keys inside it — title, hint, `:label`s, button text, prose. So a new
  section is searchable the day it is written, and in all 72 languages, because
  those keys already are; English keys stay searchable at a lower weight whatever
  the app is in. Three things follow. What a section never *says* goes in its
  `:keywords="$t('…')"` prop (never drawn; the theme grid, in no section, has
  them on its row of `TABS`). A section a *platform* never draws is named in
  `PLATFORM_SECTIONS` by its page's `v-if` variable, or it is offered and lands
  on nothing. And the reader is regexes over the template, so keep a section's
  title a `$t` call on the tag — `check:settings-search` fails when a page has a
  section the search can't read, and holds first results in ten languages
  (folding, unspaced scripts, inflected endings, typos). Matching is ours, not a
  dependency: a fuzzy library scores one pattern against one string, and a query
  here is several words spread over a section's title, labels and page name.
- Vuetify's own labels come through vue-i18n once `@nuxtjs/i18n` is installed
  (vuetify-nuxt-module swaps its locale adapter), so each generated catalog
  *imports* them — `import { sl as $vuetify } from 'vuetify/locale'` — rather
  than inlining 200 strings 72 times. Vuetify ships 39 of the 72, and the other
  33 rendered a raw `$vuetify.close` on screen: those import `i18n/vuetify/<code>.ts`
  instead, which is hand-written and which the script only ever *imports* — it
  never reads, rewrites or deletes one. Those are deliberately partial (the keys
  the components we actually mount can render, and no more), because a missing
  key falls back to English one at a time; see `i18n/vuetify/README.md`.
- `app/utils/*` and `app/composables/*` are auto-imported; so are Vuetify
  components and the Tauri wrappers in `app/modules/tauri.ts`.
- The `check:*` scripts run these files under `bun` with no Nuxt around them, so
  anything reaching `app/utils` imports `./i18n-stub` first — value-as-key makes
  the identity `$t` exactly what the app renders in English.
- Comments explain *why*, not what. Match that.

## The app ships with no sources — keep it that way

Ventic searches only the servers a user adds under *Settings → Sources*. That is
a deliberate line, not an oversight, and it is the whole reason this project can
be published:

- **Never add a default, fallback, suggested or hard-coded source URL** — not in
  `app/utils/torrents.ts`, not in the settings store's default, not as an
  "example" in a placeholder, the README, a comment, or the UI. The empty list
  is the feature.
- **Don't add a source registry, directory, auto-discovery, or bundled list**,
  and don't link to a specific source from anywhere in the repo. A user typing a
  URL they found themselves is the entire onboarding flow.
- A source is a plain HTTP+JSON endpoint (Stremio addon protocol). Don't grow
  this into a plugin runtime that executes third-party code — it buys nothing
  and adds an RCE surface.
- `ventic://` deep links stage a source and **always ask before adding it**
  (`plugins/deeplink.client.ts` → `ui.pendingSource` → the dialog in
  `pages/settings/sources.vue`). Never add one straight from a link: a web page must
  not be able to change what the app searches. Publishing such a link is for
  *other people's* sites — don't add one to this repo.
- Naming: a **source** is a configured server; a **release** is one result it
  returned. Don't blur them in UI copy.
- The engine, the magnet paste box and the downloads UI are a general-purpose
  torrent client and stay useful with zero sources. Don't gate them behind one.

`bun run check:torrents` covers the empty-list, fan-out and dedupe behaviour.

- **A phone has no sidebar; it has a bar along the bottom.** Below `md` the
  default layout mounts `AppNav.vue` instead of `AppDrawer.vue`: Home, Movies,
  TV Shows, Library (the three lists share the stop, and `LibraryBrowser`'s
  heading is the switcher between them) and More, a sheet holding Anime, Live
  TV, Downloads, Settings and Account. `/settings` is then a *page* — the list
  of sections, which is what a phone's settings opens on — and only redirects
  to the first section where there is a sidebar to list them. The transfers and
  settings shells keep their own section drawers, so `ui.drawer` still exists
  and the edge swipe only fires where one of those is mounted.
- **A television has neither; it has a rail.** `isTv()` swaps the app bar and
  `AppDrawer` for `TvNav.vue`, an icon rail that opens to labels while it holds
  focus, with search as its first stop (the search page draws its own field on
  a TV, the bar being gone). That rail and everything else a remote walks is
  zoned: `data-dpad-zone` remembers where focus was and hands it back on the
  way in, so up from a row returns to the card it left. Rows pin the
  focused card to their leading edge and the page centres vertically, on a TV
  only. The rules and the measurements are in the tv-remote-ui skill.
- **No slider a remote has to reach.** Every value in Settings that was a
  `v-slider` is a `settings-stepper` — less, the value, more — over a range or
  a short list of stops (`app/utils/steps.ts`), because a 0.02-step slider is
  forty presses to cross and up/down leave it changed. The seek bar in the
  player stays (left/right on it is the only way to scrub), and the colour
  spectrum stays for a mouse but hides itself on a television, as does the
  poster-size slider on the browse bar. `bun run check:steps` holds both.
- **A tooltip is `v-tooltip`, never `title`.** A `title` attribute is the
  *browser's* tooltip — an unstyled OS box, half a second late, in the system
  font on the system grey, and unreachable from a remote. Worse, it is the one
  tooltip `layers.css`'s `html.tv .v-tooltip { display: none }` cannot hide, so
  it is exactly the affordance a television must not get. Write
  `v-tooltip:top="$t('…')"` on the element instead, component or not. It is also
  what names an icon-only button for a screen reader (`plugins/tooltip.client.ts`
  sets the `aria-label`), so don't use a `<v-tooltip>` child: that one names
  nothing and mounts for every button there is. A `title` on a *component* is only a prop where the
  component declares one — `v-card`, `settings-section`, `library-browser` do;
  `v-btn`, `v-icon` and `v-slider` do not, and each quietly passed it through to
  its root element and grew the native tooltip that way. So the
  `vue/no-restricted-syntax` pair in `eslint.config.mjs` works off an allow-list
  (`TITLE_PROP`) rather than off the tag being lowercase: a new component with a
  title prop fails `bun run lint` until it is named there, which is the safe
  direction to fail in. Lint is the only reason this stays fixed — a native
  tooltip is invisible in review and looks deliberate on screen.
- **Hold a card for what hover used to offer.** The favourite, watchlist and
  watched buttons on a card are `tabindex="-1"` pointer extras, so a finger and
  a remote never reached them. `MediaMenu.vue` is those four as a sheet, mounted
  once in the layout and opened by one `contextmenu` event on the card: a
  right-click, a finger held on it (the WebView fires it for a long press), or
  a held OK. That last one is MainActivity's, and it has to *keep the press
  back*: the WebView clicks a focused link on the key's way **down** (measured:
  `click` eight milliseconds after `keydown`, half a second before `keyup`), so
  the first DOWN is swallowed, a repeat of it is the hold (`window.__tvHold`),
  and a release with no repeat replays the kept DOWN — a click on release, as a
  tap has always been. `check:dpad` holds that hook's name across Kotlin and
  the plugin like the other two.

## Every UI change is also a TV change

The app is driven by a remote — up, down, left, right, OK, back — as often as by
a mouse. **Read `.claude/skills/tv-remote-ui/SKILL.md` before adding or changing
any interactive UI**: pages, dialogs, lists, cards, control bars, overlays.

The short version: real `<a>`/`<button>` elements only, every `hover:` needs a
`focus` twin, decorative overlay buttons take `tabindex="-1"`, and nothing may
depend on typing or pointing. `app/plugins/dpad.client.ts` handles the rest.
