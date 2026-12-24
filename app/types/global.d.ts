declare interface ModuleOptions {
  prefix: false | string
}

declare interface Window {
  /**
   * What Android's BACK key calls (see gen/android MainActivity.kt), defined by
   * plugins/dpad.client.ts. `false` means nothing was left to go back to.
   */
  __tvBack?: () => boolean

  /**
   * What Android's OK key calls, for the controls its own DPAD_CENTER handling
   * misses. `false` means the page did nothing and the key is the WebView's.
   */
  __tvOk?: () => boolean

  /**
   * What a *held* OK calls: the remote's long press, answered as a
   * `contextmenu` on whatever has focus. `true` means a card put its sheet up
   * and the release must not click through to it.
   */
  __tvHold?: () => boolean
}

/** The language flags as SVG markup, keyed by icon name — see `flagSvgs` in nuxt.config. */
declare module 'virtual:flags' {
  const svgs: Record<string, string>
  export default svgs
}

/** Every shipped theme's colours — see `loadThemes` in theme/themes.ts. */
declare module 'virtual:themes' {
  const themes: Record<import('~/theme/presets').ThemeName, import('vuetify').ThemeDefinition>
  export default themes
}
