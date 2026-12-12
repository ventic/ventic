/**
 * Ready-made blocks for the CSS box in Settings → Appearance → Display. A
 * preset is ordinary CSS dropped into that box between two marker comments, so
 * it can be read, edited and taken out again like anything typed there —
 * switching it off removes exactly the block and leaves the rest alone.
 *
 * They restyle the chrome through the `--panel-*` and `--menu-*` variables in
 * assets/css/layers.css rather than by out-ranking its rules, which the box is
 * unlayered and never could; `bun run check:theme` holds the names together.
 */

export interface CssPreset {
  id: string
  title: () => string
  css: string
}

export const CSS_PRESETS: CssPreset[] = [
  {
    id: 'liquid-glass',
    title: () => $t('Liquid glass'),
    css: `/* Clearer panes and a deeper blur that lifts the colour behind them, light
   on every rim, and the sidebar and the phone's bar floating free of the
   window's edges. */
:root {
  --panel-tint: 42%;
  --panel-filter: blur(30px) saturate(190%) brightness(1.05);
  --menu-tint: 58%;
  --menu-filter: blur(30px) saturate(190%) brightness(1.05);
}

.panel,
.v-overlay__content > :is(.v-card, .v-list, .v-sheet) {
  border: 1px solid rgb(255 255 255 / 0.1);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 0.25),
    inset 0 -1px 0 rgb(255 255 255 / 0.05),
    0 18px 48px rgb(0 0 0 / 0.28);
}

.v-overlay__content > :is(.v-card, .v-list, .v-sheet) {
  border-radius: 26px !important;
}

.v-navigation-drawer.panel:not(.v-navigation-drawer--rail) {
  margin: 12px;
  width: 224px !important;
  height: calc(100% - 24px) !important;
  border-radius: 28px;
}

.bottom-bar {
  margin: 0 12px calc(12px + var(--safe-bottom));
  padding-bottom: 0 !important;
  border-radius: 28px;
}`,
  },
]

const start = (id: string) => `/* ventic:${id} */`
const end = (id: string) => `/* end ventic:${id} */`

export function hasPreset(css: string, id: string) {
  return css.includes(start(id))
}

/** The box's text with the preset added at the end, or its block taken out. */
export function withPreset(css: string, preset: CssPreset, on: boolean) {
  const at = css.indexOf(start(preset.id))
  const to = css.indexOf(end(preset.id))
  if (!on)
    return at < 0 || to < 0 ? css : `${css.slice(0, at).trimEnd()}\n${css.slice(to + end(preset.id).length).trimStart()}`.trim()
  if (at >= 0)
    return css
  return `${css.trimEnd()}${css.trim() ? '\n\n' : ''}${start(preset.id)}\n${preset.css}\n${end(preset.id)}\n`
}

/**
 * How many top-level rules the browser threw away: it parses what it can and
 * drops the rest without a word, so a typo otherwise looks like a rule that
 * "does nothing". Counted against the blocks the text opens at the top level.
 */
export function droppedRules(css: string) {
  if (typeof CSSStyleSheet === 'undefined')
    return 0
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
  let depth = 0
  let blocks = 0
  for (const c of plain) {
    if (c === '{' && depth++ === 0)
      blocks++
    else if (c === '}')
      depth = Math.max(0, depth - 1)
  }
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  return Math.max(0, blocks - sheet.cssRules.length)
}
