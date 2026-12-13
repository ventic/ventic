// How a preset block opens in the box (`start` in utils/css-presets), known
// here without loading that module; check:theme holds the two together.
const MARK = '/* ventic:'
const loaded = shallowRef<typeof import('~/utils/css-presets')>()

/**
 * The CSS presets, fetched the first time one is in the box and never before.
 * They are an experiment most people never switch on, and the liquid glass
 * block alone is 20 KB of CSS that every launch would otherwise parse for
 * nobody. Until then this is `undefined` and the box applies as stored.
 */
export function usePresets() {
  const settings = useSettingsStore()
  watchEffect(() => {
    if (!loaded.value && settings.customCss.includes(MARK)) {
      import('~/utils/css-presets').then(m => {
        loaded.value = m
      })
    }
  })
  return loaded
}
