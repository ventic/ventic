// Self-check for what keeps the app drawable on a television:
// `bun scripts/check-perf.ts`.
//
// None of this is logic with a return value to assert on — it is CSS, and the
// only thing that catches a regression is measuring frames on a real TV, which
// no test can do. What it *can* do is hold the shape of the fix in place, since
// every rule here was reverted one at a time on the test set and the frame rate
// measured, and every one of them is a line another change would remove without
// noticing: an effect looks free on the laptop it was written on.
//
// Measured on a Philips TPM191E (1.5GHz quad A53, 1080p), release build, home
// page loaded to 278 cards — none of this / always-on half / switch as well:
//
//   scrolling the page      16.1 → 36.0 → 39.4 fps
//   ten d-pad moves          3.1 → 13.1 → 22.8 fps
//
// The always-on half is the bigger win and costs nothing to look at. The switch
// is worth having anyway: it nearly doubles what a remote feels like, because
// moving focus is what fires the transitions and scrolling largely doesn't.
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { Glob } from 'bun'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const card = read('app/components/MediaCard.vue')
const layers = read('app/assets/css/layers.css')
const background = read('app/components/AppBackground.vue')
const settings = read('app/stores/settings.ts')
const appearance = read('app/pages/settings/appearance/display.vue')
const app = read('app/app.vue')
const row = read('app/components/ScrollRow.vue')
const cast = read('app/components/CastRow.vue')
const person = read('app/pages/person/[id].vue')
const library = read('app/components/LibraryBrowser.vue')

// --- Always on, no setting: these cost nothing to look at ---

// Worth 2x on its own — the browse pages mount hundreds of cards and without it
// a TV paints every one of them, on screen or not.
assert.match(
  card,
  /\[content-visibility:auto\]/,
  'MediaCard must skip rendering off-screen cards (content-visibility)',
)
assert.match(
  card,
  /containIntrinsicSize/,
  'content-visibility needs a size to reserve, or the scrollbar jumps as cards are drawn',
)

// WebKitGTK mispaints a content-visibility subtree while something inside it
// animates, and again if the containment itself is switched — three separate
// bugs came out of splitting these two across different elements (the overlay
// blinking through the zoom, the title vanishing while hovered, the rating and
// the tick vanishing on the way out). The skip and the transform have to name
// the same element, and the badges and text have to stay outside both.
const poster = card.match(/<media-poster[\s\S]*?\/>/)?.[0] ?? ''
assert.match(
  poster,
  /\[content-visibility:auto\]/,
  'the skip belongs on the poster — the element the hover zoom is on',
)
assert.match(
  poster,
  /group-hover:scale/,
  'the hover zoom belongs on the same element as the skip, never inside it',
)

// A picture that won't load is the placeholder, not the browser's broken-image
// icon with the title over the rating — and it is asked for again when the
// network is back, or a library opened on a plane stays grey until a restart.
const picture = await Bun.file('app/components/MediaPoster.vue').text()
assert.match(picture, /@error="fail"/, 'a failed picture is noticed')
assert.match(picture, /failed\.value\.at === returns\.value/, 'and gets another try once the network has come back')

// A cast row is twenty faces the page below the fold, and a person's page is a
// whole filmography — the same two answers as the card grid, for the same
// reason. The credits are *paged* as well as skipped: content-visibility saves
// the paint of a card, not the cost of mounting three hundred of them.
const face = cast.match(/<media-poster[\s\S]*?\/>/)?.[0] ?? ''
assert.match(face, /\[content-visibility:auto\]/, 'a cast face skips paint off screen, like a card')

// A library is all here at once, and one brought in from another app is thousands
// of titles: 4,000 cards were 56,000 elements, 2.5 s before History drew at a
// quarter of a laptop's speed and 7 rows a second under a held Down. Drawn as it
// is scrolled it is 0.2 s and 15 rows.
assert.match(library, /shown\.value\.slice\(0, count\.value\)/, 'Favourites, Watchlist and History are drawn as they are scrolled')
assert.match(library, /:items="drawn"/)
// The same library is one string in localStorage, written whole every time: 25 ms
// on a laptop for four thousand films, and it was every two seconds of a film.
assert.match(read('app/components/MpvPlayer.vue'), /tick % 50 === 0\)\s+saveProgress\(\)/, 'the place in a film is not written down more than every ten seconds')
assert.match(read('app/stores/library.ts'), /'ventic\.progress'\), \{\}, plain\)/, 'and not through Vue\'s proxies')
assert.match(face, /group-hover:scale/, 'and the zoom is on that same element — see above')
assert.match(cast, /containIntrinsicSize/, 'a skipped face still needs a size reserved')
assert.match(
  person,
  /useInfiniteScroll[\s\S]*?shown\.value \+= PAGE/,
  'the credits grid grows as it is scrolled — mounting every credit at once is what a TV cannot afford',
)

// One frame-buffer readback per card, twenty on screen at once. Comments are
// stripped first — the one above the badge says the word to explain its absence.
assert.doesNotMatch(
  card.replace(/<!--[\s\S]*?-->|\/\/[^\n]*/g, ''),
  /backdrop-blur/,
  'no backdrop-filter on a card: it is per-card GPU work for an effect too small to see',
)

// The blurred art never moves, but it sits behind a scrolling page — without its
// own compositor layer the blur is redone every frame.
assert.match(background, /ventic-backdrop/, 'the backdrop art needs the class the CSS promotes')
assert.match(
  layers,
  /\.ventic-backdrop\s*\{[^}]*will-change:\s*transform/,
  'the backdrop art must be promoted to its own layer so its blur is cached',
)

// --- Behind the switch ---

for (const [what, re] of [
  ['transitions', /html\.reduce-effects \*[\s\S]{0,200}?transition:\s*none\s*!important/],
  ['the frosted chrome', /html\.reduce-effects\s*\{[^}]*--panel-filter:\s*none\s*!important[^}]*--menu-filter:\s*none\s*!important/],
  ['the backdrop art', /html\.reduce-effects \.ventic-backdrop\s*\{[^}]*display:\s*none/],
] as const)
  assert.match(layers, re, `reduce-effects must drop ${what}`)

// A frozen spinner reads as a hung app, and the skeletons are the only other
// animation here — so the switch deliberately leaves `animation` alone. Costs
// nothing either: measured, the frame rate came back from transitions, not these.
assert.doesNotMatch(
  layers,
  /html\.reduce-effects[\s\S]{0,200}?animation:\s*none/,
  'reduce-effects must not stop animations — the loading spinners are animations',
)

// Unblurred, a translucent surface is a window onto the page behind it — so the
// frost can't go without the surface turning solid with it. It goes through the
// variables the panels are drawn from (Settings → Appearance writes them), and
// with `!important` so neither those settings nor the CSS box can win it back.
// A *clear* panel is left clear: it has no frost to lose.
assert.match(layers, /\.panel\s*\{[^}]*var\(--panel-tint[^}]*backdrop-filter:\s*var\(--panel-filter/, 'the panels must be drawn from the variables the switch overrides')
assert.match(layers, /html\.reduce-effects\s*\{[^}]*--menu-tint:\s*100%\s*!important/, 'reduce-effects must make menus and dialogs opaque, not only unblurred')
assert.match(layers, /html\.reduce-effects:not\(\.clear-panels\)\s*\{[^}]*--panel-tint:\s*100%\s*!important/, 'reduce-effects must make a frosted panel opaque, not only unblurred')

// --- The rows ---

// A card crossing under a stationary cursor mounts the hover overlay, moves the
// backdrop and starts the poster's zoom — a whole row of that per flick
// of the wheel, which is what made paging a row flicker and shift+wheel stutter.
// On the track, not the scroller: a scroller that ignores the pointer never sees
// the wheel either, and the page would scroll instead of the row.
assert.match(
  row,
  /:class="\{ 'pointer-events-none': gliding \}"/,
  'a moving row must take its cards out of the pointer\'s way',
)
assert.doesNotMatch(
  row.replace(/<!--[\s\S]*?-->/g, ''),
  /snap-x|snap-start/,
  'no scroll-snap on a row: it re-animates after every wheel notch and every appended page',
)

// `useScroll` measures on mount and on scroll only, and a row is empty when it
// mounts — both arrows came up disabled and stayed there until it was dragged.
assert.match(row, /useResizeObserver\(\[scroller, track\], measure\)/, 'the arrows must re-measure as cards arrive')

// A remote's row is all scroll events and no pointer, so the class toggle above
// was a restyle of the whole track per press for nobody.
assert.match(row, /if \(!pointer\)\s+return/, 'only a pointer needs a gliding row out of its way')

// --- Focus: what one d-pad press costs ---
//
// Measured on the set, ten presses along a row 150ms apart: 25–35 fps with
// 11–14 long frames before, 44–51 with 0–3 after. Each of these was most of it.

// Mounting the hover overlay on focus was 96 ms of Vue work per press.
assert.doesNotMatch(card, /@focus="[^"]*hover = true/, 'focusing a card must not mount its hover overlay')

// Animated, the scale restyled and re-layerized the whole document every frame
// (36–41 fps against 53–55 snapped), and on the link rather than the frame it
// restyled four times as much.
const focused = layers.match(/html\.dpad \.tile:focus \.tile-frame \{[^}]*\}/)?.[0] ?? ''
assert.match(focused, /transform: scale/, 'a focused card grows its frame')
assert.doesNotMatch(layers, /\.tile-frame\s*\{[^}]*transition/, 'and snaps: a transform transition runs on the main thread there')

// --- What a remote opens: one long frame each, so nothing in it that can wait ---

// The subtitle tabs answer a press before they build anything: the tab moves at
// once and the rows follow a frame later, and a tab once built is only hidden.
// Keyed per tab, a press showed nothing until the next tab's every row existed
// (the language list is a row and a flag per language).
const player = read('app/components/MpvPlayer.vue')
assert.doesNotMatch(player, /:key="menu \+ subTab"/, 'the subtitle tabs must not be rebuilt on every switch')
assert.match(player, /v-show="pane === 'language'"/, 'a built tab is hidden, not unmounted')
// A page that asks for the next frame is given one whether or not anything in it
// changed, and in a WebView that is the app's window drawn over the film again.
// The player asked sixty times a second for as long as one was on; Android's
// clock is a timer, and the loop is only for a window that has to be chased.
assert.match(player, /if \(exo\)\s+startClock\(\)\s+else\s+rafId = requestAnimationFrame\(frame\)/, 'nothing asks for frames while a film plays on Android')
assert.match(player, /Math\.floor\(position\.value \* steps\) \/ steps/, 'and the bar moves when it has somewhere to go, not at the frame rate')
assert.match(player, /watch\(subTab, tab => built\.has\(tab\) && tab !== 'language' \? showPane\(\) : requestAnimationFrame\(\(\) => setTimeout\(showPane\)\)\)/, 'a new tab\'s rows follow it a painted frame later, a built one\'s at once')

// A show's page opened as one ~400ms frame on the set: the episode grid and the
// recommendations were a thousand elements below the fold. Both wait to be
// near, measured against the page's scroller — with the viewport as the root a
// margin is never more than zero, because the scroller clips them first.
const title = read('app/pages/[type]/[id].vue')
const ratings = read('app/components/EpisodeRatings.vue')
assert.match(title, /<v-lazy[^>]*:options="ahead"[^>]*>\s*<media-slider/, 'More like this mounts as it comes near')
assert.match(title, /get root\(\) \{\s+return page\.value/, 'against the page scroller')
assert.match(ratings, /v-for="season in near \? rows : \[\]"/, 'the episode grid builds its cells only once near')
assert.match(ratings, /root: scroller/, 'and asks the page scroller, not the viewport')

// A long season's episodes were a thousand elements in the frame its page
// opened in (300ms at TV speed). They mount a screen ahead, the same way.
const season = read('app/pages/tv/[id]/season/[season]/index.vue')
assert.match(season, /<v-lazy v-for="episode in season\?\.episodes"[^>]*:options="ahead"/, 'episodes mount as they come near')
assert.match(season, /get root\(\) \{\s+return page\.value/, 'against the page scroller')

// A popular film is two hundred releases at a dozen components each: mounted at
// once they froze a TV for two seconds after the search answered, spinner and
// all. A page at a time, the rest as the list scrolls.
const picker = read('app/components/TorrentPicker.vue')
assert.match(picker, /v-for="t in visible"/, 'the release list renders a page, not every release')
assert.match(picker, /useIntersectionObserver\(more,/, 'and grows as it scrolls')
assert.doesNotMatch(picker, /useInfiniteScroll\(/, 'without a layout forced as the dialog mounts')

// Thirty seasons in a row were most of a long show's first frame on the set.
const seasons = read('app/components/MediaSeasons.vue')
assert.match(seasons, /v-for="season in seasons\.slice\(0, shown\)"/, 'the season row mounts a screenful')
assert.match(seasons, /:can-load="shown < seasons\.length" @end="shown \+= PAGE"/, 'and the rest as it nears its end')
// Measured on the set after paging: 25 rows of v-btn, v-chip and v-icon were
// still 1.2s. Plain elements, as in the downloads list, took it to 0.4s.
const rows = picker.slice(picker.indexOf('v-for="t in visible"'), picker.indexOf('</v-card-text>'))
assert.doesNotMatch(rows, /<v-(?:btn|chip|icon)\b/, 'a release row is plain elements, not Vuetify components')

// --- Tooltips: a component each, quadratic in a row, invisible on a TV ---
//
// Vuetify's `v-tooltip` mounts a VTooltip per element at mount and on every
// re-render, walking its component's tree each time. Measured on the set: ~1 s
// of a film's page opening (47 tooltips, two per cast card) and 6 s of an
// 800-cell ratings grid. Ours mounts the real one only when a mouse or keyboard
// focus arrives, and never on a television — which needs the module to stop
// importing Vuetify's straight into every template.
const nuxtConfig = read('nuxt.config.ts')
const tooltip = read('app/plugins/tooltip.client.ts')
assert.match(nuxtConfig, /ignoreDirectives: \['Tooltip'\]/, 'templates must resolve v-tooltip at runtime, or the plugin is never asked')
assert.match(tooltip, /directive\('tooltip'/, 'the plugin registers v-tooltip')
assert.match(tooltip, /if \(tv\)\s+return/, 'a television never mounts one')
assert.match(tooltip, /pointerType !== 'mouse'/, 'nor does a finger')
// It is also the name of a button that is only an icon, which is "button" to a
// screen reader otherwise: 119 of them were. A `<v-tooltip>` child names nothing,
// and mounts for every button there is.
assert.match(tooltip, /name\(el, binding\)\s+if \(tv\)/, 'a television has no tooltips, but its buttons have names')
for (const file of new Glob('app/**/*.vue').scanSync(new URL('..', import.meta.url).pathname))
  assert.doesNotMatch(read(file).replace(/<!--[\s\S]*?-->/g, ''), /<v-tooltip/, `${file}: write v-tooltip on the element itself`)

// --- Wiring: a setting nothing reads is a setting that does nothing ---

assert.match(settings, /reduceEffects = useLocalStorage\('ventic\.reduceEffects'/, 'the setting is stored')
assert.match(settings, /'ventic\.reduceEffects', isTv\(\) \?\? false/, 'a television gets it on by default')
assert.match(settings, /return \{[^}]*reduceEffects/, 'the store must expose it')
assert.match(
  app,
  /classList\.toggle\('reduce-effects', settings\.reduceEffects\)/,
  'the setting must put the class on <html>, which is what the CSS keys off',
)
assert.match(appearance, /v-model="settings\.reduceEffects"/, 'Appearance needs the switch')

console.log('check-perf: ok')
process.exit(0)
