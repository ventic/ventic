<script setup lang="ts">
import type { Media } from '~/utils/tmdb'
import { mdiBookmark, mdiBookmarkOutline, mdiCheck, mdiDotsVertical, mdiEye, mdiEyeOutline, mdiHeart, mdiHeartOutline, mdiPlay, mdiStar } from '@mdi/js'

const props = defineProps<{ media: Media }>()

const ui = useUiStore()
const library = useLibraryStore()

// A show's is measured in episodes, a film's in the file — see `watchBar`.
// No room for the label a card draws beside it; the bar alone is the point here.
const bar = computed(() => library.cardBar(props.media))
const watched = computed(() => library.isWatched(props.media))

// Same reason as MediaCard: the action buttons only exist while hovered, so a
// 200-row list isn't 600 Vuetify components — and not while focused, for the
// same reason as there: a remote can't reach them, and mounting them was what
// a d-pad press spent its time on.
const hover = ref(false)
</script>

<template>
  <nuxt-link
    :to="mediaLink(media)"
    class="group flex select-none items-center gap-3 rounded-xl px-3 py-2 outline-none transition-colors odd:bg-surface-container/30 hover:bg-surface-container-high/70 focus-visible:bg-surface-container-high/70 focus-visible:ring-3 focus-visible:ring-on-surface"
    @mouseenter="hover = true; ui.preview(media)"
    @mouseleave="hover = false"
    @focus="ui.preview(media)"
    @contextmenu.prevent="ui.menuFor = media"
  >
    <div class="relative aspect-2/3 w-14 shrink-0 overflow-hidden rounded-md">
      <media-poster :src="posterUrl(media.poster, 'w154')" :alt="media.title" />
      <div v-if="hover" class="grid place-items-center absolute inset-0 bg-black/55">
        <v-icon :icon="mdiPlay" size="20" class="text-white" />
      </div>
      <div v-if="bar" class="absolute inset-x-0 bottom-0 h-1 bg-black/60">
        <div class="h-full bg-primary" :style="{ width: `${bar.fraction * 100}%` }" />
      </div>
    </div>

    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-2">
        <v-icon v-if="watched" v-tooltip:top="$t('Watched')" :icon="mdiCheck" size="16" color="primary" />
        <span class="truncate text-title-small">{{ media.title }}</span>
        <span class="shrink-0 text-body-small opacity-55">{{ media.year || $t('unknown') }}</span>
        <span v-if="media.rating" class="flex shrink-0 items-center gap-0.5 text-body-small opacity-80">
          <svg viewBox="0 0 24 24" class="size-3 fill-amber-400"><path :d="mdiStar" /></svg>
          {{ media.rating.toFixed(1) }}
        </span>
      </div>
      <div dir="auto" class="line-clamp-2 pt-0.5 text-body-small opacity-65">
        {{ media.overview || $t('No overview.') }}
      </div>
    </div>

    <!-- Fixed width so mounting the buttons on hover doesn't reflow the title.
         tabindex="-1": the row is the d-pad target, these are pointer extras —
         a remote and a finger reach the same four through the sheet, on the
         `contextmenu` above (see MediaMenu). Not on a phone at all: nothing
         hovers there, and 144px of room for buttons that never mount was a
         third of the row taken from the title. -->
    <div class="hidden w-36 shrink-0 justify-end md:flex">
      <template v-if="hover">
        <v-btn v-tooltip="library.isFavourite(media) ? $t('Remove from favourites') : $t('Favourite')" icon size="small" variant="text" color="on-surface" tabindex="-1" @click.stop.prevent="library.toggleFavourite(media)">
          <v-icon :icon="library.isFavourite(media) ? mdiHeart : mdiHeartOutline" size="18" :color="library.isFavourite(media) ? 'primary' : undefined" />
        </v-btn>
        <v-btn v-tooltip="library.inWatchlist(media) ? $t('Remove from watchlist') : $t('Add to watchlist')" icon size="small" variant="text" color="on-surface" tabindex="-1" @click.stop.prevent="library.toggleWatchlist(media)">
          <v-icon :icon="library.inWatchlist(media) ? mdiBookmark : mdiBookmarkOutline" size="18" :color="library.inWatchlist(media) ? 'primary' : undefined" />
        </v-btn>
        <v-btn v-tooltip="watched ? $t('Mark unwatched') : $t('Mark watched')" icon size="small" variant="text" color="on-surface" tabindex="-1" @click.stop.prevent="library.toggleWatched(media)">
          <v-icon :icon="watched ? mdiEye : mdiEyeOutline" size="18" :color="watched ? 'primary' : undefined" />
        </v-btn>
        <v-btn v-tooltip="$t('More')" icon size="small" variant="text" color="on-surface" tabindex="-1" @click.stop.prevent="ui.menuFor = media">
          <v-icon :icon="mdiDotsVertical" size="18" />
        </v-btn>
      </template>
    </div>
  </nuxt-link>
</template>
