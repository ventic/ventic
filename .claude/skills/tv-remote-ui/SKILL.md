---
name: tv-remote-ui
description: How this app stays usable from a TV remote (Android TV / Google TV). Read before adding or changing any interactive UI — a new page, dialog, control bar, list, card, or overlay — and before touching plugins/dpad.client.ts, utils/dpad.ts, or the Android manifest/activity. Triggers on "remote", "d-pad", "dpad", "Android TV", "smart TV", "leanback", "focus", "keyboard navigation", "arrow keys", "back button".
---

# Remote-friendly UI

Ventic runs on desktop **and** on Android TV, where the only input is a d-pad:
**up, down, left, right, OK, back**. No pointer, no hover, no text entry worth
having. Anything you add has to be reachable and legible with those six keys.

## How it already works

`app/plugins/dpad.client.ts` is the whole mechanism, and it is generic — new
pages get remote support for free as long as they follow the rules below.

- **Arrows** move focus to the nearest focusable element in that direction,
  scored by `pickDirection()` in `app/utils/dpad.ts`. Sideways drift is measured
  between the boxes' **edges**, not their centres — boxes that face each other
  at all count as level, or a 44px nav link never reaches the 361px poster
  beside it. Anything level like that beats everything that isn't, however much
  closer: a run along the toolbar has to reach Downloads 264px away rather than
  fall into the grid 74px below. Drift costs double only among equals, which is
  what keeps a grid walking straight down its column.
- **A rect is the document's, not the screen's**, so every candidate is put
  through `clipped()` first: each edge pulled inside every scroller it sits in,
  collapsing onto the edge it went past rather than being dropped. Without it a
  poster three rows above the fold still measured level with the toolbar — right
  off the search box landed on it instead of on Settings, and up out of the
  drawer landed on one 350px above the screen, after which every further press
  was measured from somewhere nobody could see. Collapsing and not dropping is
  what keeps a horizontal row walking: its next card is off the right edge by
  design, and sat on that edge it is still the nearest thing that way. It is
  handed a real `DOMRect`, whose edges are prototype getters — destructure it,
  never spread it, or every edge is `NaN` and the page answers no arrow at all.
- **A press never leaves a scroll region that still has content that way**; it
  scrolls the region instead (`scroller()`, which `nudge` shares). A title
  page's synopsis is prose, so nothing above the Play row is a target and up
  escaped straight to the toolbar — leaving the title, poster and overview
  unreachable for the rest of the visit, there being nothing to move *to* that
  would bring them back.
- **The scroll is animated, and both halves of that are ours.** `heading` holds
  where each scroller is going and `step()` eases it there on a frame loop,
  because the platform's animation cannot be retargeted: `scrollTo` with a
  smooth behaviour *cancels* whatever is running and eases in from a standstill,
  so a press landing mid-scroll stopped the page dead and started again —
  measured on the set at eight presses 120ms apart, the page crawled at 5px a
  frame for three seconds and then covered 2000px in half of one, once the
  presses stopped. Easing toward a moving target has no standstill in it, and
  costs nothing extra: the same per-frame durations as the platform's, at 60fps.
  The loop stops when it arrives, and lets go the moment a wheel or a finger
  moves the scroller instead.
- **Every decision about that scroll is taken against the page at rest.** A rect
  read mid-animation describes a page on its way somewhere, and `scrollIntoView`
  is no better — its `nearest` is measured from where the scroll has got to, so
  it asks for the whole remaining distance *plus* a row and each press of a
  burst aims further than the last. `show()` works the destination out itself
  from the resting geometry; `move()` measures candidates the same way, because
  mid-flight every row below the fold clips onto the same edge and only document
  order tells them apart, which walked the grid *backwards*; and `focusFirst()`
  likewise, or it lands on a row already on its way off the screen. A heading is
  clamped to where the scroller can stop, and re-clamped every frame — an
  unreachable one is answered with for ever, and every later press is then
  judged against a page that does not exist. `nudge` steps on from where the
  scroller is heading, and keeps focus unless the element it was on really did
  scroll out of view.
- The handler sits on `document` in the **bubble** phase and bails on
  `e.defaultPrevented`, so any component that already handles arrows keeps them:
  Vuetify sliders, lists, selects, and the player's seek keys.
- A component may own an axis but never the one that leads *out* of it, or the
  d-pad has no exit but Back. A second handler in the **capture** phase takes
  the key back for the ones that would: up/down off a `[role="slider"]` (whose
  value is left/right, and which otherwise changes as you try to leave), up/down
  off the first/last item of a `.v-list` (which otherwise wraps, so the drawer
  cycles for ever instead of letting go), and left/right off the ends of a
  `.v-slide-group` — chip groups and tabs wrap the same way, which is why the
  category chips circled instead of reaching the genre filter beside them.
- **Only `tabindex="-1"` opts out.** Vuetify's lists rove the tabindex across
  their items and park `-2` on the ones that aren't current — every drawer link
  carries it, and they are all real targets. A wrapper that merely *contains*
  other targets (the `.v-list` div is focusable itself) is not one.
- **Nothing that way?** The page scrolls by 80% of a screen instead (`nudge()`),
  then focus is dropped so the next press lands on the freshly revealed row.
  This is what makes lazily-mounted content (`v-lazy` rows) reachable at all.
- **OK** is plain Enter — the browser clicks a focused `<a>`/`<button>` itself.
  Vuetify's list items and chips handle Enter/Space too.
- **A held OK** is `window.__tvHold()`, which fires a `contextmenu` on whatever
  has focus — the same event a right-click and a finger held on a card produce,
  so a card answers all three with one handler (`MediaMenu`). The press itself
  is MainActivity's to hold back: the WebView clicks a focused link on the
  key's way **down** (measured on the set: `click` 8ms after `keydown`, 600ms
  before `keyup`), so an OK the WebView had seen would already have opened the
  card. The first DOWN is kept, a repeat of it (about half a second in) is the
  hold, and a release with no repeat replays the kept DOWN — the click lands on
  release, as a tap's does. A hold nothing claims is swallowed, not clicked.
- **Back** is `back()` in the plugin: close the top dialog, else let the page
  claim Escape (the player's menus, then leaving playback), else `router.back()`,
  else return `false` — at which point the app goes behind whatever is next
  (`backgroundApp()`, the bridge's `leave()`). On Android it arrives through
  **tauri's `back-button` plugin event**, which the plugin registers a listener
  for at boot, and that registration is the whole fix for "BACK left the film
  instead of closing the subtitle panel": tauri's own `AppPlugin` sits above
  `MainActivity` on the back dispatcher and, with no listener, pops the
  WebView's history itself whenever there is any — so the page was only ever
  asked at the root. `MainActivity`'s `backToPage` (which calls
  `window.__tvBack()`) is now the fallback for a press that lands before the
  page has loaded. Three things still have to be true for any of that to run.
  `handleBackNavigation` must be
  **`false`** — `WryActivity.setWebView` otherwise adds a callback of its own
  that does nothing but `webView.goBack()`, and it wins, because the dispatcher
  runs the last callback added and ours goes on in `onCreate` while wry's goes on
  when the webview is created. That is a silent failure with a plausible face:
  popping a history entry looks exactly like a page-level back until something is
  open in front of it, and at the root `canGoBack()` is false, so the one case
  that ever reached `__tvBack` was the one that backgrounds the app. And the
  override has to sit on
  **`OnBackPressedDispatcher`**, not on `onKeyDown`. An app targeting API 35+ gets
  predictive back, where BACK arrives through `OnBackInvokedDispatcher` and
  `onKeyDown` is never called at all; the manifest declares
  `enableOnBackInvokedCallback` so 33 and 34 take that path too, and the
  dispatcher is what both mechanisms feed. Catching the keycode instead is what
  made Android 15 phones close the app out of dialogs and out of a film.
- **And the WebView answers BACK on its own account, before any of that.** It
  pops its own history whenever `canGoBack()` is true, and it sits *below* the
  activity in the view hierarchy — `super.dispatchKeyEvent` walks the views
  before `onBackPressedDispatcher` is ever consulted. So turning wry's callback
  off was only half the job: the key was still spent on a history pop, and
  `__tvBack` ran only at the root, where there is no history to pop. Measured on
  the box: BACK on a film with the subtitle panel open left the film and never
  closed the panel, and no dialog anywhere could be closed with it.
  `MainActivity` therefore takes `KEYCODE_BACK` in `dispatchKeyEvent` and hands
  it to `onBackPressedDispatcher` itself. Predictive back never calls
  `dispatchKeyEvent`, so that is the older path being routed to the same
  callback, not a second rule.
- **Back at the root backgrounds the app, it does not finish it.** Finishing the
  activity leaves the *process* alive, and wry starts the Rust side exactly once
  per process (a `ProcessLifecycleOwner` observer that ignores being added
  twice), so the next launch built a fresh activity onto an event loop whose
  webview was already gone — and aborted. `moveTaskToBack(true)` avoids all of
  it; `onDestroy` kills the process when the activity is genuinely finishing, so
  a real close is always followed by a cold start. `bun run check:dpad` holds
  both ends of this.
- **Focus is visible** whenever `<html>` carries `.dpad`, added on the first
  arrow key and removed on the first mouse move, and it is two looks, both in
  the `vuetify-final` layer of `assets/css/layers.css`. A control (button,
  chip, list item, tab) turns **inverse**, an on-surface fill with surface
  text, which reads across a room whatever the theme's primary is; the old
  primary-coloured outline vanished against a red Play button. A picture
  (`.tile`, with a `.tile-frame` and a `.tile-ring` inside) grows 6% and
  takes a white inner ring. Anything else gets a 3px on-surface outline.
- **A card's focus is a snap, not an animation.** A CSS `transform`
  transition on the frame runs on the main thread on that webview, restyling
  and re-layerizing the whole document every frame (~30 ms each on the test
  set): animated, a burst of presses along a row ran at 36–41 fps with 17–19
  long frames, and snapped at 53–55 with 0–1. Focus must also never mount
  anything: the hover overlay mounted on `@focus` was 96 ms of Vue work per
  press, so a card's `@focus` only feeds the backdrop (`ui.preview`).
- **The TV has a rail, and the page is divided into zones.** On a TV the
  default layout mounts `TvNav.vue` instead of the app bar and drawer: an
  icon rail that opens to labels while focus is inside it (`data-dpad-drawer`,
  so it counts as beside the page). Any element with `data-dpad-zone`
  remembers the last thing focused in it, and a press that *enters* a zone
  lands there (`arrival()` in the plugin): up from a row returns to the card
  you left, not to whichever is geometrically nearest. `data-dpad-zone="current"`
  enters on its `aria-current="page"` link first, which is how left into the
  rail or a settings sidebar lands on the page you are on. A zone with
  `data-dpad-align` (a `ScrollRow`'s track) that was never visited is entered
  at its first mostly-visible card, never one hanging off the edge.
- **On a TV rows pin and the page centres.** A scroller with
  `data-dpad-align="start"` keeps the focused card at its leading edge, so a
  row moves under a fixed focus position instead of focus wandering to the
  far edge, and vertical moves centre the focused element's zone (`centred()`
  in `utils/dpad.ts`) rather than scrolling the least distance. Both are
  `isTv()` only: a pointer user reads a page, not a focus position.
- **A card off the end of a row is beside nothing outside that row.** It lies
  on the row's edge (`clipped`) so the row keeps walking, and the sliver of the
  next card shows there by design; from outside the row a sideways press took
  either for something to the right, and right off the last of Home's hero
  pills fell into the row below. So from outside a row a card must be at least
  half in view to be a target, the same test `leading` makes.
- **On a television BACK opens the sidebar before it leaves a screen.** Where
  `backTarget` would go home or out, focus first goes to the rail's current
  item, or Settings' current section; only the next press leaves. Deep in Home
  that is one press to another screen instead of the app going away.

Run `bun run check:dpad` after touching the geometry.

## Rules for new UI

1. **Everything actionable is an `<a href>` or a `<button>`.** Not a `div` with
   a click handler — that is unreachable by remote. A custom control that must
   be a div needs `tabindex="0"`, a `role`, and its own Enter/Space handling.
2. **Hover state must also be focus state.** `@mouseenter` needs a matching
   `@focus`, `hover:` needs `focus-visible:` or `group-focus-within:`. A remote
   never hovers, so hover-only affordances are invisible on a TV.
3. **Decorative or duplicate controls get `tabindex="-1"`.** Buttons layered on
   top of a card (favourite, watched, ⋮) would otherwise swallow a d-pad moving
   across the grid. The card is the target; the extras are for pointers.
4. **One obvious first stop.** The layout marks the page region with
   `data-dpad-start`; focus lands on the first thing inside it after a
   navigation. Put the primary action (Play, the first card) early in the DOM.
5. **Don't rely on typing, and don't focus a text field on the way past one.**
   Every screen has to be reachable by moving and pressing OK. In a text field
   left/right belong to the caret and up/down leave it — but on a TV a field
   that merely *has* focus puts the on-screen keyboard over the whole screen,
   and a remote crosses the app bar's search box to reach Downloads and
   Settings. So a field a d-pad can pass sits `inert` under a transparent
   `<button>` — `TvField`, which every `<v-text-field>` in the app sits inside
   (`check:dpad` holds that), and OK on that button is what focuses it. It has
   to be a button: the WebView drops OK for an `<input>` it thinks can't be
   edited, and Android only raises the keyboard for a focus that happens inside
   a real press — `nextTick` after the click still counts, a timer seconds later
   does not. `router.afterEach` leaves focus alone while a caret is in play, or
   the debounced search navigation snatches it away mid-word.
6. **Test at 10 feet.** Body text no smaller than `text-body-medium`, targets no
   smaller than ~40px, and never signal state with colour alone at that
   distance.
7. **Keep dialogs modal.** Vuetify overlays trap the d-pad automatically
   (`.v-overlay--active`, tooltips and snackbars excepted: neither holds anything
   to land on). Say what went wrong in a `v-snackbar`, never in a tooltip, which
   a television doesn't draw. A hand-rolled overlay has to
   either be one, or accept that the d-pad will walk out of it.

## Android TV specifics

- `gen/android/app/src/main/AndroidManifest.xml` declares
  `android.software.leanback` and `android.hardware.touchscreen` as
  `required="false"` (one APK for phones and TVs), the `LEANBACK_LAUNCHER`
  category, and `android:banner` — a TV launcher shows a blank tile without one
  (`res/drawable-xhdpi/tv_banner.png`, 320×180). Play's TV review is a person
  looking at that tile, and it rejects one without the app's name in it (TV-BN)
  or one that doesn't fill its frame — 0.8.0's was a small round logo on grey,
  and failed both. It is a render of `src-tauri/icons/tv-banner.svg`, which is
  also the listing's 1280×720 banner; edit that, never the PNG.
- `gen/android` is committed, so edits there survive; regenerating the project
  will clobber them, so re-apply the BACK callback and the
  `handleBackNavigation = false` beside it, the **OK forward and hold**
  (`dispatchKeyEvent` → `window.__tvOk`, `window.__tvHold`), the `VenticScreen` JS interface
  (fullscreen, orientation, metered network, `tv()`), the **wide viewport**
  settings, `mediaPlaybackRequiresUserGesture = false`, `Downloads.kt` with its
  `onResume`/`onPause`/`onDestroy` hooks, the process kill in `onDestroy`, the
  `windowBackground` in `res/values*/themes.xml`, and the manifest lines — the
  leanback ones, `enableOnBackInvokedCallback`, the service and its permissions —
  if that ever happens. `bun run check:android-downloads` fails loudly when the
  download half is gone, and `check:dpad` when the BACK half is.
- **A TV is 960dp wide**, which is a small laptop as far as any breakpoint is
  concerned: below every `lg:` rule the desktop layout is built on, and at twice
  the size anything wants to be across a room. `plugins/tv.client.ts` asks for a
  1280 viewport when `isTv()` (`UiModeManager`, through the bridge — a TV's user
  agent is a phone's), which needs `useWideViewPort` **and**
  `loadWithOverviewMode` in MainActivity: the first lets the page ask for more
  width than the screen has, the second scales it down to fit. With only the
  first, the right quarter of the layout is off the side of the screen. It also
  puts `.tv` on `<html>` for anything that follows from being a TV rather than
  from a width.
- **OK is not a key the page always sees.** The WebView turns DPAD_CENTER into a
  click on a link or a button, and drops it for the readonly `<input>` behind a
  Vuetify select — and it claims the key before the activity's `onKeyDown` runs,
  so the forward has to sit in `dispatchKeyEvent`. `window.__tvOk` opens what it
  can and answers `false` for everything else, and the key is passed on either
  way. Vuetify opens a select on **mousedown**, not on `click()`.
- Volume is the TV's own remote, not the app's — and the phone's own buttons.
  The player hides its volume slider on any coarse pointer for that reason.
- Playback there is the webview's `<video>`, not mpv (`app/utils/htmlvideo.ts`),
  so the player's bars stack in CSS rather than being punched out of a native
  window. A control added to `MpvPlayer.vue` works on both without extra work;
  anything reaching for `player_ipc` directly does not.
- **A set answers `hover: none` and means it**, but the webview still fires a
  `pointerenter` at whatever appears under its idea of where a pointer last was
  — the middle of the screen. One phantom enter with no leave behind it pinned
  the player's chrome open for a whole film, so anything that lets hover hold UI
  up has to check it can hover at all (`hoverable` in `MpvPlayer.vue`).
- Play/pause sits in the bottom bar on a TV (`barTransport`), not in the middle
  of the picture where a thumb would want it: a remote arrives at the bar
  anyway, and the centre cluster is up the longest of anything on screen.

## What has deliberately been left out

- **No overscan padding.** Modern Android TV doesn't overscan. Add a safe-area
  inset only if a real set clips the edges.
- **No focus animation on cards.** The 6% scale snaps (see above): the
  transition cost a third of the frame rate on the set. Scale the frame, never
  the whole link, which restyles four times as much.
- **No spatial-navigation dependency.** `pickDirection` is ~30 lines and the
  polyfills are far larger than what a poster grid needs.
