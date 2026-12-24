import type { ThemeDefinition } from 'vuetify'
import type { Preset, ThemeName } from './presets'
import { scheme } from './palette'
import { PRESETS } from './presets'
import { ramp } from './themes'

/**
 * What turns the table in ./presets into Vuetify palettes. Each theme is a full
 * MD3 token set generated from its accent (see ./palette) with the colours that
 * make it recognisable — usually its surfaces — laid back on top. So a theme is
 * defined by the two or three colours it is actually *about*, and the forty-odd
 * roles nothing hand-picks still exist and still contrast properly.
 *
 * Runs with the build, not with the app: vuetify.config.ts takes the few Vuetify
 * is started with and nuxt.config writes out the rest as `virtual:themes`, so
 * what ships is the colours. Working them out on the device was 0.65 s of every
 * launch on the test TV.
 */

/**
 * A palette from one source colour and nothing else — Material Theme Builder's
 * output, surfaces included. This is what the user's own colour produces.
 */
function generate(source: string, isDark: boolean): ThemeDefinition {
  return {
    dark: isDark,
    colors: scheme(source, isDark),
    variables: { 'overlay-background': '#181c23' },
  }
}

/** One entry of the table as a Vuetify theme. */
export function build(p: Preset): ThemeDefinition {
  const base = generate(p.accent, p.dark)
  if (!p.surface)
    return base
  return { ...base, colors: { ...base.colors, ...ramp(p.surface, p.dark), ...p.colors } }
}

/** Every entry of the table. */
export const themes = Object.fromEntries(
  Object.entries(PRESETS).map(([name, preset]) => [name, build(preset)]),
) as Record<ThemeName, ThemeDefinition>
