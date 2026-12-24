<script setup lang="ts">
import { mdiImageOffOutline } from '@mdi/js'

// Plain <img loading="lazy"> instead of <v-img>: the grid renders hundreds of
// these and v-img adds an intersection observer plus a transition per instance,
// which is what made switching layouts stutter. The browser does it for free.
const props = defineProps<{
  /** Already-sized TMDB url, or null for the placeholder. */
  src?: string | null
  alt?: string
  /** Fills its parent, which owns the aspect ratio and rounding. */
  icon?: string
  /**
   * Fit the whole picture inside the frame instead of filling it. For a channel
   * logo, which is any shape at all — cropping one cuts a broadcaster's name in
   * half. The padding is on the image so the placeholder keeps the same ground.
   */
  contain?: boolean
}>()

/**
 * The picture that would not load, and when. A browser draws that as its own
 * broken-picture icon with the title across it, on top of the rating: every card
 * of the library with no network, and any channel whose logo is a dead link. By
 * its address, so another picture in the same card gets its own chance, and only
 * until the network comes back. `returns` is read only by a card that failed.
 */
const failed = shallowRef<{ src: string, at: number }>()
const broken = computed(() => !!failed.value && failed.value.src === props.src && failed.value.at === returns.value)

function fail() {
  if (props.src)
    failed.value = { src: props.src, at: returns.value }
}
</script>

<template>
  <div class="relative size-full overflow-hidden bg-surface-container-high">
    <img
      v-if="src && !broken"
      :src="src"
      :alt="alt"
      loading="lazy"
      decoding="async"
      draggable="false"
      class="size-full"
      :class="contain ? 'object-contain p-3' : 'object-cover'"
      @error="fail"
    >
    <div v-else class="grid size-full place-items-center bg-gradient-to-br from-surface-container-high to-surface-container-lowest">
      <v-icon :icon="icon ?? mdiImageOffOutline" size="28" class="opacity-25" />
    </div>
  </div>
</template>
