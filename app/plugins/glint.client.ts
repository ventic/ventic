/**
 * Where on a control the mouse is, for a CSS preset to light the glass there:
 * `--glint-x` and `--glint-y` on whatever the preset's `glint` selector names,
 * where the mouse last was over it. A finger and a remote have no position to
 * follow, so they keep the preset's resting light, and with no preset asking
 * nothing is listened to at all.
 */
export default defineNuxtPlugin(() => {
  const settings = useSettingsStore()
  const presets = usePresets()
  const selector = computed(() => presets.value?.presetTargets(settings.customCss, 'glint') ?? '')
  // Left where it was when the pointer goes, so the light fades out on the
  // spot instead of jumping to the resting one as it goes.
  function move(e: PointerEvent) {
    const el = e.pointerType === 'mouse' ? (e.target as Element | null)?.closest<HTMLElement>(selector.value) : null
    if (!el)
      return
    const box = el.getBoundingClientRect()
    el.style.setProperty('--glint-x', `${Math.round(e.clientX - box.left)}px`)
    el.style.setProperty('--glint-y', `${Math.round(e.clientY - box.top)}px`)
  }

  watch(selector, on => {
    window.removeEventListener('pointermove', move)
    if (on)
      window.addEventListener('pointermove', move, { passive: true })
  }, { immediate: true })
})
