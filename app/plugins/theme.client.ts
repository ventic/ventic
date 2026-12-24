import { startTheme } from '~/theme/themes'

/**
 * The theme the app opens in, handed to Vuetify before there is a Vuetify.
 *
 * It is started with four themes rather than all 28 (see theme/themes.ts), so
 * the user's own may be a file to fetch first. Waited for here, the stylesheet is
 * written once and already in those colours; left to app.vue, the first page
 * would be drawn in the default theme and change a moment later.
 */
export default defineNuxtPlugin({
  // Listening before the module's own plugin, which is the one that asks.
  enforce: 'pre',
  hooks: {
    'vuetify:before-create': async ({ vuetifyOptions }) => {
      // Colours that won't load are the default theme, not a white screen.
      await startTheme(vuetifyOptions.theme as Parameters<typeof startTheme>[0], useSettingsStore())
        .catch(e => console.warn('theme: staying on the default', e))
    },
  },
})
