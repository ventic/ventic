/**
 * The language the app opens in, in place before anything is drawn.
 *
 * It was set from app.vue, which doesn't wait: a catalog is its own file, and
 * by the time it had arrived the first page was up and had already asked TMDB
 * for its rows — in English, since that is what the locale still was. Nothing
 * asks again, so Home's first rows stayed English until the app was closed, in
 * every other language, at every launch. A plugin that awaits holds the page
 * back for the one file it was going to need anyway.
 *
 * First by name, because the plugins after it may ask TMDB for something too.
 */
export default defineNuxtPlugin(async () => {
  const saved = useSettingsStore().locale
  const { locale, setLocale } = useNuxtApp().$i18n
  if (saved && saved !== locale.value)
    // A catalog that won't load is an English app, not a white screen.
    await setLocale(saved as typeof locale.value).catch(e => console.warn('locale: staying in English', e))
})
