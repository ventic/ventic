// Self-check for the generated palettes: `bun scripts/check-theme.ts`.
// The point of these asserts is legibility — a derived colour pair that fails
// WCAG AA is text nobody can read, on every screen in the app at once.
import assert from 'node:assert'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { plugin } from 'bun'
import { themes } from '../app/theme/build'
import { contrast, luminance, mix, toRgb } from '../app/theme/colour'
import { fromHue, hueOf, scheme } from '../app/theme/palette'
import { PRESET_LIST, PRESETS } from '../app/theme/presets'
import { applyTheme, isGenerated, paintedTheme, prepareTheme, REGISTERED, startTheme } from '../app/theme/themes'
import { CSS_PRESETS, currentCss, hasPreset, withPreset } from '../app/utils/css-presets'
import { lensMap } from '../app/utils/lens'
import { backdropFor } from '../app/utils/tmdb'
import vuetifyConfig from '../vuetify.config'
import './i18n-stub'

assert.deepEqual(toRgb('#ffffff'), [255, 255, 255])
assert.deepEqual(toRgb('fff'), [255, 255, 255], 'short form, and the hash is optional')
assert.deepEqual(toRgb('#3f5f90'), [63, 95, 144])

assert.equal(mix('#000000', '#ffffff', 0), '#000000')
assert.equal(mix('#000000', '#ffffff', 1), '#ffffff')
assert.equal(mix('#000000', '#ffffff', 0.5), '#808080')

assert.equal(luminance('#000000'), 0)
assert.equal(luminance('#ffffff'), 1)
assert.equal(Math.round(contrast('#000000', '#ffffff')), 21)
assert.equal(contrast('#123456', '#123456'), 1)

// A half-typed hex reaches the generator on every keystroke of the picker.
for (const junk of ['', '#', '#12', 'nonsense'])
  assert.ok(scheme(junk, true).primary, `the generator survives "${junk}"`)

// The hue slider's two directions have to agree, or the thumb jumps as it moves.
for (let h = 0; h < 360; h += 15)
  assert.ok(Math.abs(hueOf(fromHue(h)) - h) <= 2, `hue ${h} came back as ${hueOf(fromHue(h))}`)

/**
 * Every `on-x` in a palette, against the `x` it is drawn on. MD3 guarantees
 * 4.5:1 for these by construction — this is what catches a hand-picked override
 * that quietly breaks the guarantee, which is the only way a shipped theme can
 * end up unreadable now.
 */
function pairs(colors: Record<string, string>) {
  const out: [string, string][] = []
  for (const key of Object.keys(colors)) {
    if (!key.includes('on-'))
      continue
    // `on-primary-fixed-variant` is drawn on `primary-fixed`; `inverse-on-surface`
    // on `inverse-surface`.
    const bg = key.replace('on-', '')
    const base = colors[bg] ? bg : colors[bg.replace(/-variant$/, '')] ? bg.replace(/-variant$/, '') : ''
    if (base)
      out.push([key, base])
  }
  return out
}

function readable(name: string, colors: Record<string, string>) {
  for (const [on, bg] of pairs(colors)) {
    assert.ok(
      contrast(colors[on]!, colors[bg]!) >= 4.5,
      `${name}: ${on} is unreadable on ${bg} (${contrast(colors[on]!, colors[bg]!).toFixed(2)}:1)`,
    )
  }
}

// Every colour anyone can pick, on both kinds of theme.
const samples = [
  '#ffffff',
  '#000000',
  '#a8c8ff',
  '#3f5f90',
  '#ff0000',
  '#00ff00',
  '#0000ff',
  '#f2e14c',
  '#7a5900',
  '#88c0d0',
]

for (const source of samples) {
  for (const dark of [true, false])
    readable(`${source} on a ${dark ? 'dark' : 'light'} theme`, scheme(source, dark))
}

// One table is the whole registry: every entry has to produce a palette Vuetify
// can be handed, and a name the settings page can print on its tile.
for (const [name, preset] of PRESET_LIST) {
  assert.ok(themes[name], `${name} produced no palette`)
  assert.ok(preset.title.trim(), `${name} has no title`)
}
assert.equal(PRESET_LIST.length, Object.keys(themes).length, 'every theme is built exactly once')

// Both filters on the theme tab have to have something under them.
for (const dark of [true, false])
  assert.ok(PRESET_LIST.some(([, p]) => p.dark === dark), `no ${dark ? 'dark' : 'light'} theme to show`)

// app.vue swaps to these two by name when the palette follows the artwork —
// renaming one is a theme change that silently stops happening.
for (const name of ['generated', 'generatedLight'] as const)
  assert.ok(PRESETS[name]?.generated, `${name} must be flagged generated`)
assert.equal(PRESET_LIST.filter(([, p]) => p.generated).length, 2, 'exactly two generated palettes')

// Text on the surfaces the app actually paints, for each shipped theme.
for (const [name, theme] of Object.entries(themes)) {
  const c = theme.colors as Record<string, string>
  readable(name, c)
  for (const surface of ['background', 'surface', 'surface-container', 'surface-container-high']) {
    assert.ok(
      contrast(c['on-surface']!, c[surface]!) >= 4.5,
      `${name}: on-surface is unreadable on ${surface} (${contrast(c['on-surface']!, c[surface]!).toFixed(2)}:1)`,
    )
  }
  assert.ok(
    contrast(c.primary!, c['surface-container']!) >= 3,
    `${name}: the accent doesn't stand out against the panels it sits on (${contrast(c.primary!, c['surface-container']!).toFixed(2)}:1)`,
  )
  // Every role the app paints with exists in every theme — a missing one falls
  // back to Vuetify's own default, which belongs to no palette here.
  for (const role of ['primary', 'secondary', 'tertiary', 'error', 'success', 'warning', 'info', 'scrim', 'inverse-surface', 'primary-fixed'])
    assert.ok(c[role], `${name} has no ${role}`)
}

// --- What the palette is read off --------------------------------------------

// With "take the colour from what's on screen", the backdrop *is* the palette's
// source, so which picture wins decides the whole interface's colour.
const ART = '/art.jpg'
const MINE = 'data:image/jpeg;base64,x'

assert.equal(backdropFor('off', ART, MINE, true), undefined, 'off means off, picture or not')
assert.match(backdropFor('art', ART, MINE, false)!, /art\.jpg$/, 'poster art ignores the picture')
assert.equal(backdropFor('art', null, MINE, true), undefined, 'and shows nothing before any art')
// The point of the setting: the user's own picture is what the app rests on.
assert.equal(backdropFor('custom', ART, MINE, false), MINE, 'a browsed row never covers the picture')
assert.match(backdropFor('custom', ART, MINE, true)!, /art\.jpg$/, 'a title the user opened does')
assert.equal(backdropFor('custom', null, MINE, true), MINE, 'a title with no art falls back to it')
assert.equal(backdropFor('custom', ART, '', false), undefined, 'and no picture chosen is a flat colour')

// And which colour goes with it. The whole interface changes on this, so it may
// only change once per picture: the backdrop moves to a new title a decode
// before the new colour exists, so anything derived from the *requested*
// picture repaints the app in the outgoing one's colours on the way in.
const MOCHA = { theme: 'mocha', source: '#cba6f7', themeFromArt: true, colourFromPicture: false }
const ORANGE = '#ff8800'
const GREEN = '#00aa55'

assert.deepEqual(paintedTheme(MOCHA, { url: ART, colour: ORANGE }, MINE), { theme: 'generated', source: ORANGE })
// The flash this replaced: a colour with no picture of its own is the last
// picture's, and painting it is the film you just left colouring the one you opened.
assert.deepEqual(paintedTheme(MOCHA, { url: '', colour: GREEN }, MINE), { theme: 'mocha', source: MOCHA.source })
// A picture that decoded but wouldn't give its pixels back (no CORS) is no colour at all.
assert.deepEqual(paintedTheme(MOCHA, { url: ART, colour: '' }, MINE), { theme: 'mocha', source: MOCHA.source })
// The user's own picture is not artwork — until they say it is.
assert.deepEqual(paintedTheme(MOCHA, { url: MINE, colour: GREEN }, MINE), { theme: 'mocha', source: MOCHA.source })
assert.deepEqual(
  paintedTheme({ ...MOCHA, colourFromPicture: true }, { url: MINE, colour: GREEN }, MINE),
  { theme: 'generated', source: GREEN },
)
assert.deepEqual(paintedTheme({ ...MOCHA, themeFromArt: false }, { url: ART, colour: ORANGE }, MINE), { theme: 'mocha', source: MOCHA.source })
// A light theme keeps its light: the two generated palettes are not interchangeable.
assert.equal(paintedTheme({ ...MOCHA, theme: 'latte' }, { url: ART, colour: ORANGE }, MINE).theme, 'generatedLight')

// --- What the app starts with ------------------------------------------------

// Vuetify writes CSS for every theme it knows, at every launch and again at
// every change of colour, so it knows the bases, the two that move and the one
// in use. The rest are a file nuxt.config writes, stood in for here.
plugin({
  name: 'virtual-themes',
  setup: build => void build.module('virtual:themes', () => ({ loader: 'object', exports: { default: JSON.parse(JSON.stringify(themes)) } })),
})
assert.deepEqual(JSON.parse(JSON.stringify(themes)), themes, 'the themes survive being written out as a file')
assert.deepEqual(Object.keys(vuetifyConfig.theme.themes), [...REGISTERED])
assert.ok(REGISTERED.includes('dark') && REGISTERED.includes('light'), 'Vuetify lays every other theme over these two')
assert.deepEqual(PRESET_LIST.filter(([, p]) => p.generated).map(([name]) => name), REGISTERED.filter(isGenerated), 'and both generated ones are there to be written over')

type Registry = Parameters<typeof startTheme>[0]['themes']
const registry = (): Registry => structuredClone(vuetifyConfig.theme.themes)
const RED = { source: '#ff0000' }

// Whatever the app opens in is in place, in its own colours, before Vuetify is.
for (const [name, preset] of PRESET_LIST) {
  const options = { themes: registry(), defaultTheme: 'dark' }
  await startTheme(options, { theme: name, ...RED })
  assert.equal(options.defaultTheme, name)
  assert.equal(options.themes[name]!.colors!.primary, preset.generated ? scheme('#ff0000', preset.dark).primary : themes[name].colors!.primary, `${name} starts in its own colours`)
  assert.ok(Object.keys(options.themes).length <= REGISTERED.length + 1, `${name} brings nothing else with it`)
}
const unknown = { themes: registry(), defaultTheme: '' }
await startTheme(unknown, { theme: 'no-such-theme', ...RED })
assert.equal(unknown.defaultTheme, 'dark', 'a name no build knows is the default theme')

// Picked while it runs: fetched if Vuetify hasn't met it, and from then on it
// goes on in the same tick, as a colour being dragged has to.
const painted: string[] = []
const themesNow = { value: registry() }
const vuetify = { themes: themesNow, change: (name: string) => painted.push(name) } as unknown as Parameters<typeof applyTheme>[0]
assert.ok(!themesNow.value.mocha)
await prepareTheme(themesNow.value, 'mocha')
assert.deepEqual(themesNow.value.mocha, themes.mocha)
assert.equal(prepareTheme(themesNow.value, 'mocha'), undefined, 'a theme in hand is not waited for')
applyTheme(vuetify, { theme: 'mocha', ...RED })
assert.deepEqual(themesNow.value.mocha, themes.mocha, 'and a fixed theme keeps the colours it shipped with')
for (const [name, dark] of [['generated', true], ['generatedLight', false]] as const) {
  assert.equal(prepareTheme(themesNow.value, name), undefined, 'the generator is fetched once')
  for (const source of ['#ff0000', '#00aa55']) {
    applyTheme(vuetify, { theme: name, source })
    assert.equal(themesNow.value[name]!.colors!.primary, scheme(source, dark).primary, `${name} follows its source colour`)
  }
}
assert.deepEqual(painted, ['mocha', 'generated', 'generated', 'generatedLight', 'generatedLight'])

// An import is all it takes to put Google's colour library, a tenth of the
// bundle, back into every launch, and nothing would look different.
for (const file of globSync('app/**/*.{ts,vue}')) {
  if (['app/theme/build.ts', 'app/pages/settings/appearance/index.vue'].includes(file))
    continue
  assert.ok(!/^import (?!type).*from '(?:~\/theme|\.{1,2}(?:\/theme)?)\/(?:palette|build)'/m.test(readFileSync(file, 'utf8')), `${file} imports the colour generator outright: loadPalette() in theme/themes.ts is the way to it`)
}

// --- Presets -----------------------------------------------------------------

// A theme's backdrop is written straight onto the ui store when it is picked,
// so anything wrong here is silent: the theme just brings the wrong look with it.
for (const [name, { backdrop }] of PRESET_LIST) {
  if (!backdrop)
    continue
  // An image nothing is told to show is dead weight — 'custom' is the mode that
  // paints one.
  if (backdrop.image)
    assert.equal(backdrop.mode, 'custom', `${name} ships a background but doesn't switch to it`)
  // Shipped backgrounds are files in public/; a wrong path fails to load at
  // runtime and leaves a flat colour, which looks like nothing happened.
  if (backdrop.image?.startsWith('/'))
    assert.ok(existsSync(`public${backdrop.image}`), `${name}'s background is missing: public${backdrop.image}`)
  if (backdrop.tint !== undefined)
    assert.ok(backdrop.tint >= 0.2 && backdrop.tint <= 1, `${name}'s tint is outside what the slider can undo`)
  if (backdrop.blur !== undefined)
    assert.ok(backdrop.blur >= 0 && backdrop.blur <= 80, `${name}'s blur is outside what the slider can undo`)
}

// The one contrast pair no palette can fix, because it isn't a palette: a
// button builds its own spinner and passes it no colour, meaning inherit, and
// an unqualified `VProgressCircular` default overrides that. Left alone, every
// filled primary button spun primary on primary — a label in on-primary and,
// the moment it started working, nothing anyone could see. `currentColor` is
// what hands the inherit back; `undefined` cannot be used, because
// vuetify-nuxt-module serialises the config and drops the key.
const btn = vuetifyConfig.defaults.VBtn as { VProgressCircular?: { color?: string } }
assert.equal(btn.VProgressCircular?.color, 'currentColor', 'a button\'s loading spinner inherits its label colour')

// --- Theme backgrounds and the glass ---

// A theme's picture is two files: the one behind the app and the tile's copy
// (a photograph only — the drawn ones are vectors). And a photograph is never
// shipped without a row in CREDITS.md, the attribution its licence asks for.
const credits = readFileSync('public/backgrounds/CREDITS.md', 'utf8')
for (const [name, p] of PRESET_LIST) {
  const image = p.backdrop?.image
  if (!image)
    continue
  assert.ok(existsSync(`public${image}`), `${name}'s background ${image} is missing`)
  if (image.endsWith('.webp')) {
    assert.ok(existsSync(`public${image.replace('/backgrounds/', '/backgrounds/thumbs/')}`), `${name}'s background has no thumbnail for the theme grid`)
    assert.ok(credits.includes(`| ${image.split('/').pop()} |`), `${name}'s photograph has no row in public/backgrounds/CREDITS.md`)
  }
}

// The presets restyle the panels only through the variables layers.css reads
// — an unlayered rule can't beat that rule's `!important` — so a name that
// drifts on either side is a preset that silently does nothing.
const layers = readFileSync('app/assets/css/layers.css', 'utf8')
// usePresets loads this module only once the box holds a preset, and spots one
// by its opening marker without loading it: they must agree on what that is.
const mark = readFileSync('app/composables/usePresets.ts', 'utf8').match(/MARK = '([^']+)'/)![1]!
for (const preset of CSS_PRESETS) {
  assert.ok(withPreset('', preset, true).startsWith(mark), `preset ${preset.id} opens with something usePresets won't see`)
  for (const [, variable] of preset.css.matchAll(/(--(?:panel|menu)-[a-z]+)\s*:/g))
    assert.ok(layers.includes(`var(${variable}`), `preset ${preset.id} sets ${variable}, which layers.css never reads`)
  const on = withPreset('a { color: red }', preset, true)
  assert.ok(hasPreset(on, preset.id))
  assert.equal(withPreset(on, preset, true), on, 'adding a preset twice adds it once')
  assert.equal(withPreset(on, preset, false), 'a { color: red }', 'taking a preset out leaves exactly what was there')
  assert.equal(withPreset(withPreset('', preset, true), preset, false), '')

  // The two variables the app sets only on what a preset names: CSS reading
  // one the preset never asks for is glass that silently never bends or lights.
  assert.equal(preset.css.includes('var(--lens'), !!preset.lens, `preset ${preset.id}: --lens in its CSS and a lens selector go together`)
  assert.equal(preset.css.includes('var(--glint-'), !!preset.glint, `preset ${preset.id}: --glint-x/y in its CSS and a glint selector go together`)

  // A block written by an older build reads as this one's; an edited one, or
  // one from before the marker carried a hash, is somebody's and stays.
  const stale = withPreset('a { color: red }', { ...preset, css: 'a { color: blue }' }, true)
  assert.equal(currentCss(stale), on, 'an untouched preset block follows the preset')
  const edited = on.replace(preset.css, `${preset.css}\nb { color: green }`)
  assert.equal(currentCss(edited), edited, 'an edited preset block is left alone')
  const unhashed = on.replace(/ #\w+ \*\//, ' */').replace(preset.css, 'a { color: blue }')
  assert.equal(currentCss(unhashed), unhashed, 'a block with no hash is left alone')
  assert.ok(hasPreset(unhashed, preset.id) && !hasPreset(withPreset(unhashed, preset, false), preset.id))
}

// The lens: flat in the middle, pulling inward at every rim, the two sides
// mirror images, and nothing at all outside a rounded corner. A sign flipped
// here is glass that pushes the picture out of itself instead of bending it in.
{
  const w = 120
  const h = 44
  const map = lensMap(w, h, 22, 18)
  const at = (x: number, y: number) => [map[(y * w + x) * 4], map[(y * w + x) * 4 + 1]]
  assert.deepEqual(at(60, 22), [128, 128], 'the middle of the glass is flat')
  assert.ok(at(30, 0)[1] > 200, 'the top rim looks down into the glass')
  assert.ok(at(30, h - 1)[1] < 56, 'the bottom rim looks up into it')
  assert.ok(at(0, 22)[0] > 200 && at(w - 1, 22)[0] < 56, 'each end looks inward')
  for (let x = 0; x < w; x++)
    assert.equal(at(x, 22)[0] + at(w - 1 - x, 22)[0], 256, 'left and right are mirror images')
  assert.deepEqual(lensMap(40, 40, 8, 10).slice(0, 2), new Uint8ClampedArray([128, 128]), 'outside a rounded corner nothing moves')
}

console.log('check-theme: ok')
