<script setup lang="ts" generic="T extends string">
/**
 * A row of mutually exclusive choices — the settings page's tabs, the
 * background modes, the theme filter.
 *
 * Plain buttons rather than `v-btn-toggle`, which marks its choice with a 12%
 * tint of the accent: under this red that is 4.49:1 against its own label and
 * reads as barely-pressed across a room, and overriding it fights Vuetify's own
 * `text-primary`. Real buttons are also what a d-pad can walk along.
 */
defineProps<{
  /**
   * `title` is a function, not a string: every options table in the app is
   * built when its module loads, before `$t` has a locale — see SECTIONS in
   * the settings store.
   */
  options: readonly { value: T, title: () => string, icon?: string }[]
  /** Sized to its labels rather than the page — a filter under a heading, not a tab bar. */
  inline?: boolean
}>()
const model = defineModel<T>({ required: true })

/**
 * The choice is marked by one pill that moves, not a fill on each button, so a
 * change slides from one to the next the way Vuetify's tabs do. It is placed by
 * its two edges rather than a position and a width: the leading edge goes first
 * and the trailing one follows a beat later, and that stretch is what reads as
 * a drop of liquid rather than a box on rails.
 *
 * A row wider than the screen (four levels in Russian, on a phone) scrolls
 * sideways rather than running off the edge, and the pill scrolls with it:
 * its edges are in the row's own coordinates.
 */
const root = ref<HTMLElement>()
const edges = ref<{ left: number, right: number }>()
const toEnd = ref(true)
// The first placement lands where it is; only a change afterwards slides.
const ready = ref(false)

function place() {
  const box = root.value
  const chosen = box?.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (!box || !chosen)
    return
  const next = { left: chosen.offsetLeft, right: box.clientWidth - chosen.offsetLeft - chosen.offsetWidth }
  if (edges.value)
    toEnd.value = next.left >= edges.value.left
  edges.value = next
  if (!ready.value)
    requestAnimationFrame(() => ready.value = true)
}

watch(model, () => nextTick(place))
// Labels change width with the language, and an `inline: false` row with the page.
useResizeObserver(root, place)
</script>

<template>
  <div
    ref="root"
    class="segment no-scrollbar relative max-w-full flex gap-1 overflow-x-auto rounded-full bg-surface-container-low/60 p-1"
    :class="inline ? 'self-start' : 'w-full'"
  >
    <span
      v-if="edges"
      class="segment-thumb pointer-events-none absolute inset-y-1 rounded-full bg-primary"
      :class="ready && (toEnd ? 'to-end' : 'to-start')"
      :style="{ left: `${edges.left}px`, right: `${edges.right}px` }"
      aria-hidden="true"
    />
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      class="relative flex items-center justify-center gap-2 border-none rounded-full px-4 py-2 text-label-large transition-colors duration-120"
      :class="[
        inline ? '' : 'flex-1',
        model === option.value
          // Its own fill only until the pill has been measured, one frame.
          ? ['text-on-primary font-medium', edges ? 'bg-transparent' : 'bg-primary']
          : 'bg-transparent text-on-surface hover:bg-surface-container-high focus-visible:bg-surface-container-high',
      ]"
      :aria-pressed="model === option.value"
      @click="model = option.value"
    >
      <v-icon v-if="option.icon" :icon="option.icon" size="20" />
      {{ option.title() }}
    </button>
  </div>
</template>

<style scoped>
@layer app {
  /* A slight overshoot on both edges, the trailing one 70ms behind. */
  .to-end {
    transition:
      right 320ms cubic-bezier(0.3, 1.18, 0.5, 1),
      left 320ms cubic-bezier(0.3, 1.18, 0.5, 1) 70ms;
  }

  .to-start {
    transition:
      left 320ms cubic-bezier(0.3, 1.18, 0.5, 1),
      right 320ms cubic-bezier(0.3, 1.18, 0.5, 1) 70ms;
  }
}
</style>
