<script setup lang="ts">
import type { Media } from '~/utils/tmdb'
import { mdiBookmark, mdiBookmarkOutline, mdiCheck, mdiDotsVertical, mdiEye, mdiEyeOutline, mdiHeart, mdiHeartOutline, mdiPlay, mdiStar } from '@mdi/js'

const props = defineProps<{
  media: Media
  /** Show the title and year under the poster. */
  detail?: boolean
  /** Overrides the detail page as the destination — the resume rows play directly. */
  to?: string
}>()

const ui = useUiStore()
const library = useLibraryStore()
const calendar = useCalendarStore()

// The bar measures a film's place in the file and a show's place in the show,
// so it has to say which — see `watchBar`. The tick is about the title as a
// whole, which is a different question.
const bar = computed(() => library.cardBar(props.media))
const watched = computed(() => library.isWatched(props.media))
/** A followed show with an episode out this week that hasn't been watched. */
const fresh = computed(() => props.media.type === 'tv' && calendar.isNew(props.media.id))

// A grid holds hundreds of these, and the overlay's buttons and tooltips are ~9
// Vuetify components each — mounting them per card is what made switching
// layouts stutter. Only the hovered card pays for them.
//
// Hover only, not focus. Its buttons are pointer extras a remote can't reach
// (tabindex="-1"), and mounting them was most of what a d-pad press cost: 96ms
// of Vue work per move along a row on the test TV, in a press that had 16ms to
// spend. Which card a remote is on is `.tile`'s focus style in layers.css.
const hover = ref(false)

// The browse pages hold hundreds of cards and a TV's GPU repaints all of them,
// on screen or not — the home page scrolled at 5fps on the test set. This is the
// browser's own answer: skip layout and paint for a card that isn't visible.
// It doubled the scroll frame rate there and costs nothing on a desktop.
//
// The size is only what to reserve for a poster never yet drawn — `auto` means
// the real one is remembered from then on — but it has to be close, or the
// scrollbar jumps as the guesses are replaced.
//
// One rule decides where it goes, and it took three bugs to find: **the
// containment boundary and the animation boundary have to be the same element.**
// WebKitGTK (the Tauri webview on Linux) mispaints a `content-visibility`
// subtree while something *inside* it animates, and mispaints it again if the
// containment itself changes — so with this on the card, the hover zoom blinked
// the ring, the badges and the overlay, and switching it off on hover to stop
// that dropped the title instead, for as long as the pointer was there.
//
// So it sits on the poster itself, which is the element the zoom is already on
// (the class below goes to MediaPoster's own root). A transform on the contained
// element scales an already-rastered box and never touches its subtree, so there
// is nothing inside for the engine to re-decide, and nothing is switched.
//
// Everything else — the badges, the tick, the bar, the ring, and the two lines
// of text under the poster — is outside both. They are boxes and glyphs a few
// dozen pixels across, and they are also the pieces that kept disappearing. The
// image is what actually costs a frame, and the image is what this skips.
//
// The size is a safety net rather than a guess: the poster is `size-full` inside
// a fixed `aspect-2/3` frame, so its box is settled by layout whether the
// contents are drawn or not — which is why there is no `auto` keyword here and
// no way for the scrollbar to jump.
const reserve = computed(() => `${ui.cardWidth}px ${Math.round(ui.cardWidth * 1.5)}px`)
</script>

<template>
  <nuxt-link
    :to="to ?? mediaLink(media)"
    class="tile group block select-none outline-none"
    @mouseenter="hover = true; ui.preview(media)"
    @mouseleave="hover = false"
    @focus="ui.preview(media)"
    @contextmenu.prevent="ui.menuFor = media"
  >
    <!-- The frame: it owns the aspect ratio and clips the zoom to the rounded
         corners. Deliberately plain — no containment and no transform, so the
         badges and the ring below are never inside either. -->
    <div class="tile-frame relative aspect-2/3 overflow-hidden rounded-xl bg-surface-container">
      <media-poster
        :src="posterUrl(media.poster, ui.posterSize)"
        :alt="media.title"
        class="transition-transform duration-500 group-hover:scale-105 [content-visibility:auto]"
        :style="{ containIntrinsicSize: reserve }"
      />

      <!-- Inline svg rather than v-icon: this badge is on every card. No
           backdrop-blur either: it is one readback of the frame buffer per card,
           twenty of them on a screen, and at 43x20 under a 65% black fill there
           was nothing to see for it — worth a quarter of the frame rate on a TV. -->
      <div v-if="media.rating" class="absolute left-1.5 top-1.5 flex items-center gap-0.5 rounded-full bg-black/65 px-1.5 py-0.5 text-label-small text-white">
        <svg viewBox="0 0 24 24" class="size-3 fill-amber-400"><path :d="mdiStar" /></svg>
        {{ media.rating.toFixed(1) }}
      </div>

      <!-- Watched: a filled tick opposite the rating, drawn in the accent so
           it reads as state and not as another rating. Shape as well as colour,
           because at 10 feet colour alone doesn't carry. -->
      <div v-if="watched" class="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-primary text-on-primary">
        <svg viewBox="0 0 24 24" class="size-3.5 fill-current"><path :d="mdiCheck" /></svg>
      </div>
      <!-- Words rather than a dot: this is the one badge that asks for
           something, and a dot says nothing at ten feet. -->
      <div
        v-if="fresh"
        class="absolute top-1.5 rounded-full bg-primary px-1.5 py-0.5 text-label-small text-on-primary"
        :class="watched ? 'right-8' : 'right-1.5'"
      >
        {{ $t('New') }}
      </div>

      <transition
        enter-active-class="transition-opacity duration-200"
        leave-active-class="transition-opacity duration-200"
        enter-from-class="opacity-0"
        leave-to-class="opacity-0"
      >
        <!-- tabindex="-1" throughout: these sit on top of the card, so a d-pad
             moving across the grid would step into them instead of the next
             card. The card itself is the target; these are pointer extras. A
             remote and a finger get the same four through the sheet instead —
             `contextmenu` above, which is a right-click, a long press, or a
             held OK (see MediaMenu). -->
        <div v-if="hover" class="absolute inset-0 flex flex-col justify-between bg-gradient-to-t from-black/90 via-black/25 to-black/45">
          <div class="flex justify-end">
            <v-btn v-tooltip="library.isFavourite(media) ? $t('Remove from favourites') : $t('Favourite')" icon size="small" variant="text" color="white" tabindex="-1" @click.stop.prevent="library.toggleFavourite(media)">
              <v-icon :icon="library.isFavourite(media) ? mdiHeart : mdiHeartOutline" size="18" :color="library.isFavourite(media) ? 'primary' : undefined" />
            </v-btn>
            <v-btn v-tooltip="library.inWatchlist(media) ? $t('Remove from watchlist') : $t('Add to watchlist')" icon size="small" variant="text" color="white" tabindex="-1" @click.stop.prevent="library.toggleWatchlist(media)">
              <v-icon :icon="library.inWatchlist(media) ? mdiBookmark : mdiBookmarkOutline" size="18" :color="library.inWatchlist(media) ? 'primary' : undefined" />
            </v-btn>
            <v-btn v-tooltip="watched ? $t('Mark unwatched') : $t('Mark watched')" icon size="small" variant="text" color="white" tabindex="-1" @click.stop.prevent="library.toggleWatched(media)">
              <v-icon :icon="watched ? mdiEye : mdiEyeOutline" size="18" :color="watched ? 'primary' : undefined" />
            </v-btn>
          </div>

          <div class="grid place-items-center">
            <div class="grid size-11 place-items-center rounded-full bg-primary text-on-primary">
              <v-icon :icon="mdiPlay" size="26" />
            </div>
          </div>

          <div class="flex items-end justify-between gap-1 p-1">
            <div v-if="!detail" class="min-w-0 pb-1 pl-1 text-white">
              <div class="line-clamp-2 text-title-small">
                {{ media.title }}
              </div>
              <div class="text-body-small opacity-70">
                {{ media.year || $t('unknown') }}
              </div>
            </div>
            <v-spacer v-else />
            <v-btn v-tooltip="$t('More')" icon size="small" variant="text" color="white" tabindex="-1" @click.stop.prevent="ui.menuFor = media">
              <v-icon :icon="mdiDotsVertical" size="18" />
            </v-btn>
          </div>
        </div>
      </transition>

      <!-- How far in you got. Sits under the overlay so it survives hover, and
           only while there is something left to come back to — a finished title
           says so with the tick instead. -->
      <div v-if="bar" class="absolute inset-x-0 bottom-0">
        <!-- On the rating's own fill: a shadow alone was lost over a poster
             whose lettering is as white as this is, which is most of them. -->
        <div v-if="bar.label" class="mb-1 ml-1.5 w-fit rounded-full bg-black/65 px-1.5 py-0.5 text-label-small text-white">
          {{ bar.label }}
        </div>
        <div class="h-1 bg-black/60">
          <div class="h-full bg-primary" :style="{ width: `${bar.fraction * 100}%` }" />
        </div>
      </div>

      <!-- The highlight is drawn *inside* the poster. An outside ring sits
           beyond the card's box, where the scroll container it lives in clips
           it — the top row of a grid and the first card of a row lose it. -->
      <div class="tile-ring" />
    </div>

    <div v-if="detail" class="pt-2">
      <div class="truncate text-title-small">
        {{ media.title }}
      </div>
      <div class="truncate text-body-small opacity-55">
        {{ media.year || $t('unknown') }}
      </div>
    </div>
  </nuxt-link>
</template>
