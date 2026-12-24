<script setup lang="ts">
import type { Media } from '~/utils/tmdb'
import { mdiAlertCircleOutline, mdiMovieOpenOutline, mdiRefresh } from '@mdi/js'

const props = withDefaults(defineProps<{
  items: Media[]
  pending: boolean
  done: boolean
  error?: string
  /** How far from the end of the list more is asked for, in pixels. */
  ahead?: number
}>(), { ahead: 900 })

const emit = defineEmits<{ load: [] }>()

const ui = useUiStore()
const scroller = ref<HTMLElement | null>(null)

useInfiniteScroll(scroller, () => emit('load'), {
  distance: props.ahead,
  canLoadMore: () => !props.done && !props.pending && !props.error,
})

// A new list (filter changed, page opened) shows its own art and starts at the
// top; appending a page leaves items[0] alone, so scrolling doesn't trigger it.
// Not from behind another page, where a favourite added there changes this list:
// the art is that page's until this one is back.
let away = false
watch(() => props.items[0], first => {
  if (!first || away)
    return
  ui.ambient(first)
  scroller.value?.scrollTo({ top: 0 })
}, { immediate: true })

// The browse pages are kept alive, so coming back from a title still has every
// page you scrolled through — but KeepAlive parks the DOM off-document, and a
// detached element loses its scrollTop. Record it as it happens; by the time
// onDeactivated runs the move has already zeroed it.
let at = 0
useEventListener(scroller, 'scroll', () => {
  at = scroller.value?.scrollTop ?? at
})
onDeactivated(() => (away = true))
onActivated(() => {
  if (away && props.items[0])
    ui.ambient(props.items[0])
  away = false
  scroller.value?.scrollTo({ top: at })
})

// Placeholders only while the first page is in flight — later pages append below
// the existing ones, where the spinner already lives.
const loadingFirstPage = computed(() => props.pending && !props.items.length)

/** Settled on nothing at all, which is the `empty` slot's to explain. */
const empty = computed(() => !props.items.length && !props.pending && !props.error)
</script>

<template>
  <!-- pt-3: the scroller clips at its own edge, and a focused card in the top
       row grows by 4% each way (`.tile` in layers.css), which is where it goes.
       scroll-py: keeps the row the d-pad just moved to
       clear of the top and bottom edges. A column, so an empty list can centre
       its explanation in the space the grid would have had. -->
  <div ref="scroller" data-dpad-start class="h-full flex flex-col scroll-py-6 overflow-y-auto px-4 pb-10 pt-3 md:px-6">
    <div v-if="ui.isGrid" class="grid gap-x-4 gap-y-5" :style="{ gridTemplateColumns: ui.gridColumns }">
      <media-card
        v-for="media in items"
        :key="`${media.type}-${media.id}`"
        :media="media"
        :detail="ui.isDetailed"
      />
      <div
        v-for="n in loadingFirstPage ? 18 : 0"
        :key="`skeleton-${n}`"
        class="animate-pulse aspect-2/3 rounded-xl bg-surface-container/60"
      />
    </div>

    <div v-else class="flex flex-col gap-0.5">
      <media-row
        v-for="media in items"
        :key="`${media.type}-${media.id}`"
        :media="media"
      />
      <div
        v-for="n in loadingFirstPage ? 12 : 0"
        :key="`skeleton-${n}`"
        class="animate-pulse h-18 rounded-xl bg-surface-container/60"
      />
    </div>

    <div class="flex flex-col items-center justify-center gap-2 py-8" :class="empty && 'flex-1'">
      <v-progress-circular v-if="pending && items.length" />

      <template v-else-if="error">
        <v-icon :icon="mdiAlertCircleOutline" color="error" />
        <span class="text-body-medium opacity-70">{{ error }}</span>
        <v-btn :prepend-icon="mdiRefresh" variant="tonal" size="small" @click="emit('load')">
          {{ $t('Retry') }}
        </v-btn>
      </template>

      <slot v-else-if="empty" name="empty">
        <v-icon :icon="mdiMovieOpenOutline" size="40" class="opacity-30" />
        <span class="text-body-medium opacity-70">{{ $t('Nothing here.') }}</span>
      </slot>

      <span v-else-if="done" class="text-body-small opacity-60">{{ $t('That\'s everything.') }}</span>
    </div>
  </div>
</template>
