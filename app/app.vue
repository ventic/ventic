<script setup lang="ts">
import { applyTheme, paintedTheme, prepareTheme } from '~/theme/themes'

// The settings page only writes preferences; this is where the two global ones
// take effect. It sits in app.vue rather than a plugin because `useTheme()`
// needs the Vuetify app context.
const settings = useSettingsStore()
const ui = useUiStore()
const theme = useTheme()

/**
 * What to actually paint. Following the art reuses the two generated palettes
 * rather than adding a third — every theme Vuetify knows is more stylesheet to
 * write again — so it is the same swap the colour picker makes, with the source
 * coming off the screen instead of a slider. The user's own theme choice
 * is left alone underneath, and comes back when the setting goes off.
 */
const painted = computed(() => paintedTheme(settings, ui.shownArt, ui.backdropImage))

watch(painted, async (value, _, onCleanup) => {
  let stale = false
  onCleanup(() => (stale = true))
  // Never at launch: the theme the app opens in was put in place before Vuetify
  // was (plugins/theme.client.ts). Only the first change to one it hasn't met.
  const wait = prepareTheme(theme.themes.value, value.theme)
  if (wait) {
    await wait
    if (stale)
      return
  }
  applyTheme(theme, value)
  // Every layer under the page — the native window, the webview, and `html`
  // before a stylesheet lands — follows the colour the app is actually painted,
  // so nothing flashes somebody else's white on the way in. See utils/ground.
  rememberGround(theme.current.value.colors.background)
  // For the CSS box: Vuetify names the theme on its root, and there are 28 of
  // those, so "is this one light" is otherwise unanswerable from a stylesheet.
  document.documentElement.classList.toggle('light', !theme.current.value.dark)
}, { immediate: true })

/**
 * The other global preference kept here: the UI language.
 *
 * @nuxtjs/i18n owns the live locale, the store only remembers the choice — its
 * own memory would be a cookie, and a cookie on a `tauri://` origin is not
 * reliably kept. The URL carries no language (`strategy: 'no_prefix'`), so the
 * store is the only thing that decides which one the app opens in: it is put
 * back before the first page by plugins/00.locale.client.ts, and this follows
 * whatever the settings page switches to.
 */
// `useNuxtApp().$i18n` rather than `useI18n()`: the same composer, but typed
// flat as `Composer` instead of re-inferring vue-i18n's message-schema generics
// over all 72 locale codes, which alone costs more than TypeScript's
// instantiation budget for the whole app.
const { locale, locales } = useNuxtApp().$i18n

watch(locale, code => (settings.locale = code), { immediate: true })

/**
 * `<html lang>` and, for Arabic/Farsi/Hebrew/Urdu, `<html dir="rtl">`.
 *
 * The `dir` is what flips the whole layout, and vuetify-nuxt-module reads the
 * same `dir` off the locale list to flip Vuetify's own components (see
 * `createAdapter` in its i18n plugin). The `lang` is the full tag — `sl-SI`,
 * not `sl` — which is what `uiLocale()` reads back to format dates and money.
 *
 * Set by hand rather than through `useLocaleHead`, which is really an SEO tag
 * generator: it also writes canonical and hreflang links, and warns on every
 * render about the `baseUrl` it would need for them. This app is a bundle
 * behind a Tauri webview — it has no canonical URL and nothing to be indexed
 * by, so these two attributes are the whole of what it wants.
 */
const current = computed(() => locales.value.find(l => l.code === locale.value))

useHead({
  htmlAttrs: {
    lang: computed(() => current.value?.language ?? locale.value),
    dir: computed(() => current.value?.dir ?? 'ltr'),
  },
})

// Vuetify and UnoCSS both size in px, so the single knob that grows all of it
// at once is a zoom on the whole page. There are two of those and they are not
// equivalent, so the device picks.
//
// The webview's own zoom is the same thing Ctrl+= is, applied a level below the
// document: one coordinate system, so layout, `getBoundingClientRect`,
// transforms, child frames and `devicePixelRatio` all still agree with each
// other. CSS `zoom` is the fallback and it is the only thing in CSS that splits
// them — a rect comes back zoomed while `offsetWidth` and the px inside a
// `transform` do not — so anything that measures one and writes the other lands
// somewhere wrong and needs a compensation of its own: Vuetify's overlays (the
// shim below), Vuetify's tab slider, a YouTube embed (`--frame-zoom`). Prefer
// the real one wherever there is one.
//
// wry has no zoom on Android (its backend takes the factor and drops it) and a
// browser has no webview to ask, so those two keep CSS `zoom` and everything
// that props it up.
const nativeZoom = isDesktop()

// Whether the webview is one of the engines that implements CSS `zoom` itself
// rather than the standard property — only interesting on the fallback path.
const legacyZoom = !nativeZoom && !('currentCSSZoom' in Element.prototype)

watchEffect(() => {
  if (nativeZoom) {
    // Not persisted by any of the three webviews, so it is reapplied every launch.
    // Deliberately not falling back to CSS `zoom` when it fails: half of one
    // scheme and half of the other is worse than a scale that visibly does
    // nothing, and the only way it fails is a build missing the capability.
    useTauriWebviewWindowGetCurrentWebviewWindow()
      .setZoom(settings.uiScale)
      .catch(e => console.warn('app scale: the webview refused a zoom', e))
    return
  }
  document.documentElement.style.zoom = String(settings.uiScale)
  document.documentElement.style.setProperty('--frame-zoom', String(legacyZoom ? 1 / settings.uiScale : 1))
  // The standard `zoom` multiplies viewport units too, so a screen-high `h-app`
  // came out 125% of the screen at 125% — the phone's bottom bar and the end of
  // every page below the glass — and short of it below 100%. Divided back out
  // by `h-app` and the card width. Only measured on the standard one.
  document.documentElement.style.setProperty('--ui-zoom', String(legacyZoom ? 1 : settings.uiScale))
})

/**
 * The close button, when the user has asked the app to keep running.
 *
 * The torrent engine is this process — closing the window is what stops every
 * download — so a film left fetching wants somewhere to go that isn't the
 * taskbar. Handled here rather than in Rust for the ordinary reason: the
 * setting is a localStorage key, and only the webview can read one.
 *
 * The listener is what makes tauri hand the decision over at all (with none
 * registered it closes the window itself), so it stays registered either way
 * and answers with the setting as it is at the moment X is pressed. Getting
 * back in is the tray's Show item, or launching the app again — see
 * `show_window` in lib.rs.
 */
if (isDesktop()) {
  const win = useTauriWebviewWindowGetCurrentWebviewWindow()
  win.onCloseRequested(async e => {
    if (!settings.closeToTray)
      return
    e.preventDefault()
    // Said first: a film with no window left is a sound from nowhere, and the
    // player stops for it (see MpvPlayer.vue).
    ui.inTray = true
    await win.hide()
  })
  // Whatever brings it back shows it and asks for the focus. Both are listened
  // for, because a desktop may refuse the second.
  const back = () => ui.inTray = false
  win.onFocusChanged(({ payload }) => payload && back())
  useEventListener(document, 'visibilitychange', () => document.visibilityState === 'visible' && back())
}

// One class, one block of CSS (assets/css/layers.css) — cheaper than teaching
// every component that draws a blur or a transition about the setting, and it
// reaches Vuetify's own styles, which no prop of ours would.
watchEffect(() => {
  document.documentElement.classList.toggle('reduce-effects', settings.reduceEffects)
})

// The glass, the same way: four variables and two classes, read by the one
// rule in layers.css that draws every panel and every menu. Variables in the
// last layer rather than inline on <html>, because the CSS box in Settings is
// unlayered: it can't beat that rule's `!important`, and it couldn't beat an
// inline style either — but it does beat a layered variable, which is what
// lets a preset like "Liquid glass" in that box restyle the panels at all.
// "Improve performance" still wins, with `!important` (see layers.css).
const FROST = 'blur(24px) saturate(140%)'
useStyleTag(computed(() => {
  const tint = { solid: 1, frosted: ui.panelTint, clear: 0 }[ui.panels] ?? 0.78
  // `none`, not a blur of nothing: a zero blur is still a readback of the frame.
  return `@layer vuetify-final{:root{--panel-tint:${Math.round(tint * 100)}%;--panel-filter:${ui.panels === 'frosted' ? FROST : 'none'};--menu-tint:${ui.frostedMenus ? '78%' : '100%'};--menu-filter:${ui.frostedMenus ? FROST : 'none'}}}`
}), { id: 'ventic-glass' })
watchEffect(() => {
  document.documentElement.classList.toggle('glass-edges', ui.glassEdges)
  document.documentElement.classList.toggle('clear-panels', ui.panels === 'clear')
})

// An engine on the fallback path may implement `zoom` itself but not the
// `Element.currentCSSZoom` accessor Vuetify reads it back with, and then its
// overlay positioning silently skips the zoom correction and every tooltip and
// menu opens misplaced (it only looks right from the second open, because the
// strategy re-measures against the offsets it wrote last time). Feature
// detected, so an engine with the accessor keeps its own.
function effectiveZoom(el: Element | null): number {
  return el ? (Number.parseFloat(getComputedStyle(el).zoom) || 1) * effectiveZoom(el.parentElement) : 1
}

if (legacyZoom) {
  Object.defineProperty(Element.prototype, 'currentCSSZoom', {
    get(this: Element) {
      return effectiveZoom(this)
    },
  })
}

// One check a launch, for the badge in the toolbar. Deliberately not awaited and
// never fatal: it is a GitHub request, and being offline is the ordinary case.
useUpdatesStore().check()

// Unlayered, so a user rule beats both Vuetify's components and UnoCSS —
// otherwise "advanced" would mean "fight the cascade" (see assets/css/layers.css).
// The presets' newer text arrives with their chunk; until then a preset block
// applies as it was saved, which is the same block or an older build's.
const presets = usePresets()
useStyleTag(computed(() => presets.value?.currentCss(settings.customCss) ?? settings.customCss), { id: 'ventic-custom-css' })
</script>

<template>
  <nuxt-layout>
    <nuxt-page />
  </nuxt-layout>
  <!-- Beside the layouts rather than in one: the profile picker and the player
       have none, and the route middleware asks for the PIN before either is up. -->
  <pin-dialog />
</template>
