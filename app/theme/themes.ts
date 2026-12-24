import type { ThemeDefinition, ThemeInstance } from 'vuetify'
import type { ThemeName } from './presets'
import { mix } from './colour'
import { PRESETS } from './presets'

/**
 * Which theme is on. Each one's colours were worked out with the app (./build);
 * this is what puts the wanted one in front of Vuetify, and the only half of the
 * themes the app starts on.
 *
 * Vuetify writes a block of CSS for every theme it knows, and writes all of them
 * again whenever one changes. Knowing all 28 was 211 KB of stylesheet built and
 * parsed on every launch, and once more for every title whose artwork coloured
 * the app, to paint one of them. So it is started with `REGISTERED` and the
 * theme in use, and handed another the moment it is picked.
 */

/** The two every other theme is laid over (Vuetify's own rule), and the two whose colours move. */
export const REGISTERED = ['dark', 'light', 'generated', 'generatedLight'] as const satisfies ThemeName[]

type Themes = Record<string, ThemeDefinition>

/**
 * The nine surface slots Material wants, plus the text on them, walked out of
 * one colour: every step mixes the surface toward white on a dark theme and
 * toward black on a light one. This is what keeps a theme's own grey (Nord's
 * blue-grey, Gruvbox's brown) instead of the neutral the generator derives from
 * the accent. Everything else — containers, fixed, inverse — is generated.
 */
export function ramp(surface: string, isDark: boolean) {
  const out = isDark ? '#ffffff' : '#000000'
  const step = (amount: number) => mix(surface, out, amount)
  return {
    surface,
    'background': step(0.06),
    'surface-dim': isDark ? surface : step(0.14),
    'surface-bright': isDark ? step(0.17) : surface,
    // The lowest slot is the only one that moves the other way on a dark theme.
    'surface-container-lowest': isDark ? mix(surface, '#000000', 0.25) : '#ffffff',
    'surface-container-low': step(0.04),
    'surface-container': step(0.06),
    'surface-container-high': step(0.1),
    'surface-container-highest': step(0.15),
    'surface-light': step(isDark ? 0.17 : 0.07),
    'on-surface': step(0.9),
    'on-background': step(0.9),
    'outline': step(0.55),
    'outline-variant': step(0.24),
  }
}

/**
 * The colour every layer under the app paints while it has nothing to paint
 * yet: the native window, the webview, and `html` before a stylesheet lands.
 *
 * It is the default theme's own ground, so a cold start is the app arriving
 * rather than a flash of somebody else's white — see `ground` in nuxt.config.
 * Three of the places that need it can't import it (tauri.conf.json,
 * res/values/colors.xml, and the boot script's fallback), so `bun run
 * check:boot` asserts all four still say the same thing.
 */
// Asserted as a string rather than proved as one: Vuetify types a palette slot
// as anything a CSS colour can be, while `ramp` above only ever puts a hex there.
// `bun run check:boot` holds it to that, and to matching the three files that
// can't import it.
//
// Read off the surface ramp rather than out of ./build's `themes.dark`, which
// would bring the generator into a module the app starts on.
export const GROUND = (PRESETS.dark.colors?.background ?? ramp(PRESETS.dark.surface!, true).background) as string

/** True for the entries whose palette is computed rather than written down. */
export function isGenerated(name: string) {
  return !!PRESETS[name as ThemeName]?.generated
}

/**
 * Which theme to paint and what to generate it from. Both halves come out of
 * the *painted* picture — one url and the colour read off that url — never out
 * of `ui.backdrop`, which names the next picture the moment a title is opened
 * and so runs a decode ahead of its colour. Reading the two separately paints
 * the incoming title in the outgoing picture's colours until it loads, which is
 * one theme change too many and reads as a flash.
 */
export function paintedTheme(
  s: { theme: string, source: string, themeFromArt: boolean, colourFromPicture: boolean },
  art: { url: string, colour: string },
  ownPicture: string,
) {
  // A picture the user chose is only "what's on screen" if they say so — the
  // usual case is a background picked to go with a theme, which has no business
  // recolouring it. Artwork still moves the palette either way.
  const following = s.themeFromArt && !!art.colour
    && ((!!art.url && art.url !== ownPicture) || s.colourFromPicture)
  return {
    theme: following
      ? (PRESETS[s.theme as ThemeName]?.dark === false ? 'generatedLight' : 'generated')
      : s.theme,
    source: following ? art.colour : s.source,
  }
}

let palette: typeof import('./palette') | undefined
let shipped: Record<ThemeName, ThemeDefinition> | undefined

/** The generator (./palette), fetched the first time something wants a colour worked out. */
export async function loadPalette() {
  return palette ??= await import('./palette')
}

/** Every theme's colours — `virtual:themes`, which nuxt.config writes out of ./build. */
export async function loadThemes() {
  return shipped ??= (await import('virtual:themes')).default
}

function known(name: string) {
  return (name in PRESETS ? name : 'dark') as ThemeName
}

/**
 * What has to arrive before this theme can be painted, or nothing — which is the
 * usual answer, and lets a theme already in hand go on in the same tick.
 */
export function prepareTheme(themes: Themes, name: string): Promise<unknown> | undefined {
  const key = known(name)
  if (isGenerated(key))
    return palette ? undefined : loadPalette()
  if (!themes[key])
    return loadThemes().then(all => (themes[key] = all[key]))
}

/**
 * The generated entries are worked out from the source colour every time, so
 * they follow it rather than keeping whatever was registered at boot. A fixed
 * theme already has its colours, and working them out again was a palette's worth
 * of colour science (~25 ms on the test TV) for nothing.
 */
function paint(themes: Themes, s: { theme: string, source: string }) {
  const key = known(s.theme)
  if (palette && isGenerated(key))
    Object.assign(themes[key]!.colors!, palette.scheme(s.source, !!PRESETS[key].dark))
  return key
}

/** The theme Vuetify starts in, put in its options before it exists: see plugins/theme.client.ts. */
export async function startTheme(options: { themes: Themes, defaultTheme?: string }, s: { theme: string, source: string }) {
  await prepareTheme(options.themes, s.theme)
  options.defaultTheme = paint(options.themes, s)
}

/** Point Vuetify at a theme, `prepareTheme` having been waited for. */
export function applyTheme(theme: ThemeInstance, s: { theme: string, source: string }) {
  theme.change(paint(theme.themes.value, s))
}
