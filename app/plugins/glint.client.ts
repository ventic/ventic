import { CSS_PRESETS, hasPreset } from '~/utils/css-presets'

/**
 * Where on a control the mouse is, for a CSS preset to light the glass there:
 * `--glint-x` and `--glint-y` on whatever the preset's `glint` selector names,
 * while the pointer is over it. A finger and a remote have no position to
 * follow, so they keep the preset's resting light, and with no preset asking
 * nothing is listened to at all.
 */
export default defineNuxtPlugin(() => {
  const settings = useSettingsStore()
  const selector = computed(() => CSS_PRESETS.filter(p => p.glint && hasPreset(settings.customCss, p.id)).map(p => p.glint).join(','))
  let lit: HTMLElement | null = null

  function move(e: PointerEvent) {
    const el = e.pointerType === 'mouse' ? (e.target as Element | null)?.closest<HTMLElement>(selector.value) ?? null : null
    if (lit && lit !== el) {
      lit.style.removeProperty('--glint-x')
      lit.style.removeProperty('--glint-y')
    }
    lit = el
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
