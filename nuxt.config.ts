import type { LocaleObject } from '@nuxtjs/i18n'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import process from 'node:process'
import { themes } from './app/theme/build'
import { GROUND } from './app/theme/themes'
import i18nLocales from './i18n/i18n.locales.json'
import { version } from './package.json'
import { ESPERANTO, flag } from './scripts/flag'
import vuetifyConfig from './vuetify.config'

const host = process.env.TAURI_DEV_HOST

// The list is generated (`bun run i18n:locales`) and read back as JSON, so the
// codes and text directions arrive as plain strings; the module's own types
// name them exactly.
const { defaultLocale, locales } = i18nLocales as { defaultLocale: LocaleObject['code'], locales: LocaleObject[] }

/**
 * Inlined rather than imported, because it has to run on a webview that
 * couldn't parse the bundle — see app/boot-diagnostics.js. A separate file
 * would be one more request that can fail on the way to explaining a failure.
 */
const bootDiagnostics = readFileSync(new URL('app/boot-diagnostics.js', import.meta.url), 'utf8')
  .replace('__VERSION__', version)
  .replace('__GROUND__', GROUND)

/**
 * The last of the three layers that can flash the wrong colour before the app
 * has painted anything — the document itself.
 *
 * The other two are native and set elsewhere: the window (`backgroundColor` in
 * tauri.conf.json, `android:windowBackground` in themes.xml) and the webview
 * (the same tauri key, which wry hands to WebView2 as its default background
 * before the controller exists). Both of those default to white, which is what
 * "two white flashes on Windows" was: the Win32 window, then WebView2, then at
 * last a themed page. This closes the third gap, between the webview appearing
 * and the app's own stylesheet arriving.
 *
 * On `html` and never on `body`: body's background belongs to the theme, in the
 * `app` layer of assets/css/layers.css, and an unlayered rule here would beat
 * every layer and pin the app to one colour for good.
 */
const ground = `html{background:${GROUND}}`

/**
 * The cascade's order, said before any stylesheet can say it first.
 *
 * A layer ranks by where its name is first *mentioned* in document order, not
 * by which file meant to set the order — and which sheet loads first is not
 * ours to decide: the dev server orders its links off Vite's module graph, and
 * an HMR update once put UnoCSS's own sheet ahead of assets/css/layers.css.
 * That ranked every utility below every Vuetify component style, so `rounded`
 * props lost to `.v-list-item { border-radius: 0 }` and the sidebar went
 * square. This tag is the one sheet that always comes first, dev or built.
 *
 * `app` first on purpose: it holds bare element defaults, and `a { color }`
 * must lose to `.v-btn` for links wrapped in a button. UnoCSS utilities sit
 * after Vuetify's component styles so a utility class can override them.
 */
const layers = '@layer app, uno-base, uno-theme, vuetify-core, vuetify-components, vuetify-overrides, vuetify-utilities, uno-shortcuts, uno-default, vuetify-final;'

/**
 * Which flag each locale gets, decided here and shipped to the app as data.
 *
 * It has to be decided exactly once. `clientBundle` below inlines these icons
 * and no others, and an icon asked for by any other name is not a fallback —
 * it is a zero-width blank, because the width comes from the per-icon CSS rule
 * that was never generated. `flag()` reads `Intl`'s English country names,
 * which are the *runtime's own* CLDR copy: a page that called it again inside a
 * webview would be looking a name up in a bundle some other ICU filled, and
 * whoever's copy disagreed would silently lose a flag. Korea was the one that
 * disagreed.
 */
const flags = Object.fromEntries(locales.flatMap(l => {
  const name = flag(l.language ?? '')
  return name ? [[l.code, name]] : []
}))

/**
 * Those flags as SVG markup, keyed by the names above — the whole of what the
 * language picker and the player's track lists draw. A module of its own,
 * `virtual:flags`, which `LangFlag` imports the first time one is on screen.
 *
 * It used to be @nuxt/icon's client bundle, and that was a plugin: its runtime,
 * a SHA-256 and all 72 flags were 111 KB parsed on every launch of every device
 * for a picture that two screens deep in Settings ever shows.
 */
const twemoji = createRequire(import.meta.url)('@iconify-json/twemoji/icons.json') as {
  icons: Record<string, { body: string }>
  aliases?: Record<string, { parent: string }>
}
const flagSvgs = Object.fromEntries(Object.values(flags).map(name => {
  const [prefix, icon] = name.split(':') as [string, string]
  const body = prefix === ESPERANTO.prefix
    ? ESPERANTO.icons.esperanto.body
    : (twemoji.icons[icon] ?? twemoji.icons[twemoji.aliases?.[icon]?.parent ?? ''])?.body
  if (!body)
    throw new Error(`No Twemoji flag named ${name}`)
  return [name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" aria-hidden="true">${body}</svg>`]
}))

export default defineNuxtConfig({
  compatibilityDate: '2026-01-01',
  ssr: false,
  devtools: { enabled: false },

  modules: [
    '@vueuse/nuxt',
    '@unocss/nuxt',
    'vuetify-nuxt-module',
    '@nuxt/eslint',
    '@pinia/nuxt',
    '@nuxtjs/i18n',
  ],

  /**
   * Every translated string lives in one catalog per language
   * (i18n/locales/<code>.ts), all of it generated by `bun run i18n` — see
   * that script for the workflow, and scripts/i18n-locales.ts for where the
   * language list comes from (TMDB's, so the UI can't offer a language the
   * film data has nothing to say in).
   */
  i18n: {
    defaultLocale,
    locales,
    // No language in the URL. Prefixed routes exist so a search engine can
    // index one page per language and a person can share a localised link —
    // this app is a bundle behind a Tauri webview, with no canonical URL, no
    // crawler and no address bar, so it paid the cost and got nothing. The cost
    // was the Back button: every history entry carried a language, so stepping
    // back past a switch switched the language back.
    strategy: 'no_prefix',
    // Off because the app remembers the choice itself, in `ventic.locale` —
    // this module's own memory is a cookie, and a cookie on a `tauri://` origin
    // is not reliably kept. localStorage is where every other preference lives
    // and is what `app/utils/backup.ts` carries between machines. The restore
    // happens in app.vue.
    detectBrowserLanguage: false,
    // No `lazy` here: v10 dropped the option and lazy-loads unconditionally, so
    // `bun run build` still writes the 72 catalogs as separate chunks and only
    // the one in use is fetched.
  },
  runtimeConfig: {
    public: {
      TMDB_API: process.env.TMDB_API,
      // OpenSubtitles' own API, for the depth its Stremio mirror lacks — see
      // utils/subtitles.ts. Optional: a build without it leaves that one out.
      OPENSUBTITLES_API: process.env.OPENSUBTITLES_API,
      // The language picker's flags, worked out at build time — see `flags`.
      flags,
    },
  },
  css: [
    // The font itself, from a package rather than @nuxt/fonts: that module
    // resolves families over the network at build time, and a Flathub build has
    // none — it emitted no @font-face at all there, silently, while working
    // here. A dependency is vendored into the offline build like any other.
    // The module itself is gone too: it had nothing left to resolve, and from
    // 1.0 a family it fails to fetch fails the build.
    '@fontsource-variable/roboto',
    '@/assets/css/layers.css',
  ],

  app: {
    head: {
      title: 'Ventic',
      charset: 'utf-8',
      // viewport-fit=cover is what makes env(safe-area-inset-*) report anything
      // at all — Android draws the app under the status and gesture bars
      // (enableEdgeToEdge in MainActivity.kt), and those insets are how the
      // chrome gets out from under them. See --safe-* in assets/css/layers.css.
      viewport: 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover',
      meta: [
        { name: 'format-detection', content: 'no' },
      ],
      link: [
        { rel: 'icon', href: '/logo.svg' },
      ],
      style: [
        { innerHTML: layers + ground },
      ],
      script: [
        { innerHTML: bootDiagnostics },
      ],
    },
  },

  vuetify: {
    moduleOptions: {
      styles: { configFile: 'app/assets/css/settings.scss' },
      // Vuetify auto-imports a `useLayout` that collides with Nuxt's built-in
      // one, and warns about it on every dev boot. We only ever use these two.
      importComposables: ['useDisplay', 'useTheme'],
      // `v-tooltip` is plugins/tooltip.client.ts, which mounts Vuetify's only
      // when something comes to read it — see there for what it cost a TV.
      ignoreDirectives: ['Tooltip'],
      // The module's own `@layer` tag (rc.8 on) goes in ahead of `layers`
      // below and names only Vuetify's five, so `app` and every UnoCSS layer
      // were appended *after* vuetify-final — utilities beat every override.
      cascadeLayers: false,
    },
    vuetifyOptions: vuetifyConfig,
  },

  // Tauri modules are auto-imported from here (see app/modules/tauri.ts).
  dir: {
    modules: 'app/modules',
  },

  router: {
    options: {
      scrollBehaviorType: 'smooth',
    },
  },

  eslint: {
    config: {
      standalone: false,
    },
  },

  experimental: {
    typedPages: true,
  },

  vite: {
    plugins: [{
      name: 'ventic:flags',
      resolveId: id => id === 'virtual:flags' ? '\0virtual:flags' : undefined,
      load: id => id === '\0virtual:flags' ? `export default ${JSON.stringify(flagSvgs)}` : undefined,
    }, {
      // Every theme's colours, for whoever uses one Vuetify wasn't started with
      // and for the theme grid: see `loadThemes` in app/theme/themes.ts.
      name: 'ventic:themes',
      resolveId: id => id === 'virtual:themes' ? '\0virtual:themes' : undefined,
      load: id => id === '\0virtual:themes' ? `export default ${JSON.stringify(themes)}` : undefined,
    }],
    clearScreen: false,
    // Tauri expects TAURI_-prefixed env vars to reach the client.
    envPrefix: ['VITE_', 'TAURI_'],
    server: {
      strictPort: true,
      watch: {
        ignored: ['**/src-tauri/**'],
      },
    },
    // Every package the app imports, not just the ones a cold start reaches.
    // Vite only discovers a dependency when a module importing it is first
    // served, and then reloads the page to re-bundle — so one missing here is a
    // dev webview that reloads itself the first time a lazy page (the file
    // picker's, Settings → Account's, the phone's QR code) is opened, and Vite
    // only ever names the ones that visit happened to trip over.
    optimizeDeps: {
      include: [
        '@material/material-color-utilities',
        '@mdi/js',
        '@tauri-apps/api/app',
        '@tauri-apps/api/core',
        '@tauri-apps/api/event',
        '@tauri-apps/api/path',
        '@tauri-apps/api/webviewWindow',
        '@tauri-apps/plugin-deep-link',
        '@tauri-apps/plugin-dialog',
        '@tauri-apps/plugin-fs',
        '@tauri-apps/plugin-http',
        '@tauri-apps/plugin-notification',
        '@tauri-apps/plugin-os',
        '@tauri-apps/plugin-process',
        '@tauri-apps/plugin-shell',
        '@tauri-apps/plugin-store',
        '@tauri-apps/plugin-updater',
        'uqr',
      ],
    },
  },

  devServer: {
    host: host || '0.0.0.0',
  },

  hooks: {
    /**
     * Mobile is the one target that doesn't load the dev server directly: the
     * webview gets the frontend through Tauri's own `http://tauri.localhost`
     * proxy. Vite's HMR client dials the page's own origin, and a custom
     * protocol can't carry a WebSocket — so on Android the socket never opens.
     *
     * That shows up as a *styling* bug rather than a stale-reload one, because
     * UnoCSS generates utilities as it scans modules and ships everything past
     * the first request over HMR. No socket, no utilities, and the app renders
     * as good as unstyled with no way to reload it by hand.
     *
     * `server.ws.host`/`port` are the documented knob for this, but @nuxt/cli
     * blanks both (`attachViteHmrServer`) to pin the socket to its own dev
     * server — so point the *client* at the loopback address `adb reverse`
     * maps instead, after the CLI has had its say. `clientPort` is needed
     * because `tauri.localhost` has no port for Vite to reuse.
     *
     * Never a wildcard, though. `.env.example` sets `0.0.0.0` so the desktop
     * server listens on every interface, and that is an address to *bind*, not
     * one to dial: Linux quietly routes it to loopback, Windows refuses it
     * outright, so on Windows the socket never opened and the desktop app had
     * no hot reload at all. With no host the client dials the page's own
     * origin, which is right for the desktop webview and for a browser on the
     * LAN alike. Android dev passes `--host 127.0.0.1`, which the CLI exports
     * over whatever `.env` says.
     */
    'vite:configResolved': config => {
      if (host && !['0.0.0.0', '::'].includes(host) && config.server?.ws)
        Object.assign(config.server.ws, { host, clientPort: 3000 })
    },
  },
})
