<script setup lang="ts">
import type { MediaType } from '~/utils/tmdb'
import { mdiAlertCircleOutline, mdiBookmark, mdiBookmarkOutline, mdiEye, mdiEyeOutline, mdiHeart, mdiHeartOutline, mdiOpenInNew, mdiPlay, mdiShuffleVariant, mdiStar, mdiYoutube } from '@mdi/js'

// Keeps /foo/123 out of here; anything else 404s instead of asking TMDB.
definePageMeta({
  validate: ({ params }) => 'type' in params && (params.type === 'movie' || params.type === 'tv'),
})

const route = useRoute()
const ui = useUiStore()
const library = useLibraryStore()
const { mobile, width, height } = useDisplay()

const type = computed(() => route.params.type as MediaType)
const id = computed(() => String(route.params.id))

const { data: media, status, error } = useMediaDetail(type, id)
/** The wordmark would not load: the title in plain type takes its place. */
const lostLogo = ref(false)
const { data: collection } = useCollection(() => media.value?.collection?.id)
/** The series' own page — its art, its overview and the next film in it. */
const collectionLink = computed(() => media.value?.collection ? localePath(`/collection/${media.value.collection.id}`) : undefined)

// This page's art is the app backdrop, for exactly as long as the page is up.
let mine = 0
watch(media, value => value && (mine = ui.select(value)), { immediate: true })
onUnmounted(() => ui.release(mine))

const meta = computed(() => {
  const m = media.value
  if (!m)
    return []
  return [
    m.year,
    m.type === 'movie'
      ? runtimeText(m.runtime)
      : m.episodeCount
        ? `${$t('{count} season | {count} seasons', { count: m.seasons.length })} · ${$t('{count} episode | {count} episodes', { count: m.episodeCount })}`
        : '',
    statusText(m.status),
    m.companies.join(', '),
  ].filter(Boolean)
})

/**
 * The name it was released under, when the app's language calls it something
 * else — a Spanish film read in English, an anime in anything but Japanese. It
 * is what the film is known by where it came from, what a release is usually
 * named after, and the one line that says subtitles will be wanted. Left out
 * where it would only repeat the heading: the same words, or an English logo
 * standing in for an English original.
 */
const originalTitle = computed(() => {
  const m = media.value
  if (!m?.originalTitle)
    return ''
  const same = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()
  if (same(m.originalTitle, m.title) || (m.logo && m.lang === 'en'))
    return ''
  return m.originalTitle
})

const credits = computed(() => {
  const m = media.value
  if (!m)
    return []
  return [
    // TMDB's "xx" is "no language" — a silent film, a music video.
    { label: $t('Original language'), value: m.lang && m.lang !== 'xx' ? langName(m.lang) : '' },
    { label: m.directors.length > 1 ? $t('Directors') : $t('Director'), value: m.directors.join(', ') },
    { label: m.writers.length > 1 ? $t('Writers') : $t('Writer'), value: m.writers.slice(0, 3).join(', ') },
    { label: $t('Budget'), value: moneyText(m.budget) },
    { label: $t('Revenue'), value: moneyText(m.revenue) },
  ].filter(row => row.value)
})

const trailer = ref(false)

// A trailer on a television is the whole screen, not a card in the middle of
// one — and the window cost frames as well as room. Measured on the test set
// over 20s of the same trailer: the embed in a rounded, elevated card over the
// blurred backdrop missed 70% of its frame deadlines, and filling the screen
// instead, 24%.
//
// The rest is the size YouTube picks its stream from, which is the player's own
// box and the only lever there is — the quality parameters it once honoured are
// all ignored now. The embed asks for roughly twice its width in pixels, so a
// box this wide is what fetches 720p rather than the 1080p this decoder cannot
// hold: on the worst trailer of the three tested, the frames past the 99th went
// 129ms at 854 to 42ms at 640, and 480 bought another 8ms at a visible cost in
// sharpness. 720p blown up on a screen across a room beats 1080p that stutters.
// None of it touches a desktop, where the window is the right shape and the
// machine can afford the pixels.
const tv = isTv() === true
const FRAME_WIDTH = 640

/**
 * More like this mounts a row's height before it scrolls in, against the page's
 * own scroller — see `ahead` on Home for why the root has to be that and not
 * the viewport. Mounted with the page, a show's opened as one frame of ~400ms
 * on the test set: it and the episode grid were a thousand elements nobody had
 * scrolled to yet.
 */
const page = useTemplateRef<HTMLElement>('page')
const rowHeight = computed(() => Math.round(ui.cardWidth * 1.5) + 92)
const ahead = computed(() => ({
  get root() {
    return page.value
  },
  rootMargin: `0px 0px ${rowHeight.value}px 0px`,
}))

/**
 * The player laid out at `FRAME_WIDTH` and scaled back up to fill the screen.
 * The embed reads its own box, not ours, so this is the only lever on which
 * stream YouTube sends — there is no quality parameter it still honours.
 */
const frame = computed(() => {
  if (!tv)
    return {}
  const scale = width.value / FRAME_WIDTH
  return {
    width: `${FRAME_WIDTH}px`,
    height: `${height.value / scale}px`,
    transform: `scale(${scale})`,
    transformOrigin: 'top left',
  }
})

// WebKitGTK plays video through whatever GStreamer plugins the distribution
// installed, and on Arch the demuxers and decoders are only optdepends of
// webkit2gtk — with none of them every codec YouTube serves answers no, and the
// embed loads and stays black. So such a webview gets the browser straight away.
const embeddable = ['video/mp4; codecs="avc1.4d401f"', 'video/webm; codecs="vp9"']
  .some(t => window.MediaSource?.isTypeSupported(t))

// Escape hatch: YouTube refuses to embed some titles, and the dialog just shows
// its "unavailable" card. Opens in the OS browser under Tauri, a tab under `bun dev`.
async function openTrailer() {
  const url = `https://www.youtube.com/watch?v=${media.value?.trailer}`
  try {
    await useTauriShellOpen(url)
  }
  catch {
    window.open(url, '_blank')
  }
}

// A show has no single thing to play, so the button names (and starts) whatever
// comes next: the episode left part-way through, the one after the last one
// finished, or the very first if the show is new to you (and if it's finished,
// the very first again — there is nowhere else to go).
const firstSeason = computed(() => media.value?.seasons[0]?.number ?? 0)

const target = computed(() => {
  if (type.value !== 'tv' || !media.value)
    return null
  return nextEpisode(media.value.seasons, library.lastEpisode(id.value))
    ?? (firstSeason.value ? { season: firstSeason.value, episode: 1 } : null)
})

/** "S2 E4" — also what tells the template a show has anything playable at all. */
const targetText = computed(() => target.value ? `S${target.value.season} E${target.value.episode}` : '')

const playLink = computed(() =>
  target.value
    ? watchLink('tv', id.value, target.value.season, target.value.episode)
    : watchLink('movie', id.value),
)

// Part-way through is a resume; anything else is a play, including the next
// episode of a show you're in the middle of.
const started = computed(() => {
  const p = media.value && (target.value
    ? library.episodeProgress(id.value, target.value.season, target.value.episode)
    : library.cardProgress(media.value))
  return p && !p.watched && resumable(p.position, p.duration) ? p : null
})

// Rolled on the press, not on render: a link that changed under the cursor
// every time the page re-rendered would be a different episode from the one
// the hover said.
function playRandom() {
  const m = media.value
  if (!m)
    return
  const pick = randomEpisode(
    m.seasons,
    (season, episode) => !!library.episodeProgress(id.value, season, episode)?.watched,
    m.lastAired,
  )
  if (pick)
    navigateTo(watchLink('tv', id.value, pick.season, pick.episode))
}

const playLabel = computed(() => [
  started.value ? $t('Resume') : $t('Play'),
  targetText.value,
  remainingText(started.value) && `· ${remainingText(started.value)}`,
].filter(Boolean).join(' '))
</script>

<template>
  <div ref="page" class="h-full overflow-y-auto pb-12">
    <div v-if="error" class="flex h-full flex-col items-center justify-center gap-2">
      <v-icon :icon="mdiAlertCircleOutline" color="error" size="40" />
      <span class="text-body-medium opacity-70">{{ $t('Couldn\'t load this title.') }}</span>
      <v-btn variant="tonal" :to="localePath('/')">
        {{ $t('Go home') }}
      </v-btn>
    </div>

    <template v-else>
      <!-- data-dpad-zone: up out of the rows below comes back to the button it
           left, and a television scrolls the whole of this back into view on
           the way — poster and title, not just the row of buttons. -->
      <section data-dpad-zone class="px-4 pb-8 pt-4 md:px-6">
        <div class="media-hero">
          <div class="media-hero-poster">
            <media-poster :src="posterUrl(media?.poster, 'w500')" :alt="media?.title" />
          </div>

          <!-- The title keeps the poster company; everything else goes below
               both of them until there is room for a column. -->
          <div v-if="media" class="flex min-w-0 flex-col gap-2 self-center">
            <!-- max-w-full: a wordmark is a wide image, and `max-w-md` alone is
                 wider than a phone — the title ran off the side of the screen. -->
            <img
              v-if="media.logo && !lostLogo"
              :src="logoUrl(media.logo)!"
              :alt="media.title"
              class="max-h-16 max-w-full self-start object-contain drop-shadow-[0_2px_24px_rgba(0,0,0,0.6)] sm:max-h-24 sm:max-w-md"
              @error="lostLogo = true"
            >
            <h1 v-else class="text-headline-medium font-bold drop-shadow-[0_2px_24px_rgba(0,0,0,0.6)] sm:text-headline-large">
              {{ media.title }}
            </h1>

            <!-- `lang`, so a screen reader says it in its own language and the
                 browser picks the right glyphs for a CJK title. -->
            <p
              v-if="originalTitle"
              :lang="media.lang || undefined"
              class="text-title-medium opacity-70 drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)]"
            >
              {{ originalTitle }}
            </p>

            <p v-if="media.tagline" class="text-body-medium italic opacity-60">
              {{ media.tagline }}
            </p>
          </div>

          <div v-if="media" class="media-hero-body">
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-body-small opacity-75">
              <span class="flex items-center gap-1 opacity-100">
                <v-icon :icon="mdiStar" size="14" class="text-amber-400" />
                <span class="font-medium">{{ media.rating.toFixed(1) }}</span>
                <span class="opacity-80">({{ media.votes.toLocaleString(uiLocale()) }})</span>
              </span>
              <span v-if="media.certification" class="rounded border border-outline-variant px-1.5 py-0.5 text-label-small">
                {{ media.certification }}
              </span>
              <span v-for="part in meta" :key="part">{{ part }}</span>
            </div>

            <div class="flex flex-wrap gap-1.5">
              <v-chip v-for="genre in media.genres" :key="genre.id" size="small" :text="genre.name" />
            </div>

            <p dir="auto" class="max-w-3xl text-body-medium opacity-85">
              {{ media.overview || $t('No overview.') }}
            </p>

            <dl v-if="credits.length" class="grid grid-cols-1 gap-x-6 gap-y-1 text-body-small sm:grid-cols-2 lg:max-w-2xl">
              <div v-for="row in credits" :key="row.label" class="flex gap-2">
                <!-- Wide enough for "Original language" on one line. -->
                <dt class="w-28 shrink-0 opacity-60">
                  {{ row.label }}
                </dt>
                <!-- Two lines before it gives up: a film written by three
                     people truncated to the first and a half. -->
                <dd class="line-clamp-2 min-w-0 opacity-85">
                  {{ row.value }}
                </dd>
              </div>
            </dl>

            <!-- Six controls at `large` came to three ragged rows on a phone.
                 Play takes its own full-width row there — it is what the page is
                 for — and the rest fall in behind it at the normal size. -->
            <div class="flex flex-wrap items-center gap-2 pt-2">
              <v-btn
                v-if="type === 'movie' || target"
                :prepend-icon="mdiPlay"
                :size="mobile ? 'default' : 'large'"
                :block="mobile"
                :to="playLink"
              >
                {{ playLabel }}
              </v-btn>
              <download-button
                v-if="type === 'movie' || target"
                :id="id"
                :type="type"
                :imdb-id="media.imdbId"
                :season="target?.season"
                :episode="target?.episode"
                :size="mobile ? 'default' : 'large'"
              />
              <torrent-picker
                v-if="type === 'movie' || target"
                :id="id"
                :type="type"
                :imdb-id="media.imdbId"
                :season="target?.season"
                :episode="target?.episode"
                :size="mobile ? 'default' : 'large'"
              />
              <v-btn
                v-if="media.trailer"
                :prepend-icon="mdiYoutube"
                :size="mobile ? 'default' : 'large'"
                variant="tonal"
                @click="embeddable ? trailer = true : openTrailer()"
              >
                {{ $t('Trailer') }}
              </v-btn>
              <!-- One the profile hasn't seen while there is one. A sitcom is
                   watched this way as often as in order. -->
              <v-btn
                v-if="target && media.seasons.length"
                :prepend-icon="mdiShuffleVariant"
                :size="mobile ? 'default' : 'large'"
                variant="tonal"
                @click="playRandom"
              >
                {{ $t('Random episode') }}
              </v-btn>
              <!-- One element, so the icons can never be split across two
                   lines — a lone heart under the row was what wrapping did, and
                   the file picker left outside it was a lone folder on a TV.
                   Below sm they take a line of their own; from there on the
                   auto margin pins them to the end of whichever line they land
                   on, which is what the spacer here used to do. -->
              <div class="flex w-full items-center gap-1 sm:ms-auto sm:w-auto">
                <!-- Beside the other ways to get this playing, rather than in
                     Settings: it is a fact about this title, not a preference. -->
                <local-file-button
                  v-if="type === 'movie' || target"
                  :id="id"
                  :type="type"
                  :season="target?.season"
                  :episode="target?.episode"
                  :size="mobile ? 'default' : 'large'"
                />
                <!-- Whole-title mark. For a show that's a manual override — the
                     app can't know every episode has been seen without a season
                     fetch, and the per-episode ticks already say it. -->
                <v-btn v-tooltip="library.isWatched(media) ? $t('Mark unwatched') : $t('Mark watched')" icon variant="text" color="on-surface" :size="mobile ? 'default' : 'large'" @click="library.toggleWatched(media)">
                  <v-icon :icon="library.isWatched(media) ? mdiEye : mdiEyeOutline" :color="library.isWatched(media) ? 'primary' : undefined" />
                </v-btn>
                <v-btn v-tooltip="library.inWatchlist(media) ? $t('Remove from watchlist') : $t('Add to watchlist')" icon variant="text" color="on-surface" :size="mobile ? 'default' : 'large'" @click="library.toggleWatchlist(media)">
                  <v-icon :icon="library.inWatchlist(media) ? mdiBookmark : mdiBookmarkOutline" :color="library.inWatchlist(media) ? 'primary' : undefined" />
                </v-btn>
                <v-btn v-tooltip="library.isFavourite(media) ? $t('Remove from favourites') : $t('Favourite')" icon variant="text" color="on-surface" :size="mobile ? 'default' : 'large'" @click="library.toggleFavourite(media)">
                  <v-icon :icon="library.isFavourite(media) ? mdiHeart : mdiHeartOutline" :color="library.isFavourite(media) ? 'primary' : undefined" />
                </v-btn>
              </div>
            </div>
          </div>

          <div v-else class="media-hero-body self-center">
            <div class="animate-pulse h-10 w-2/3 max-w-sm rounded-lg bg-surface-container/60" />
            <div class="animate-pulse h-4 w-40 rounded bg-surface-container/60" />
            <div class="animate-pulse h-20 w-full max-w-2xl rounded-lg bg-surface-container/60" />
            <div class="animate-pulse h-10 w-48 rounded-lg bg-surface-container/60" />
          </div>
        </div>
      </section>

      <div class="flex flex-col gap-8">
        <!-- Above the cast: on a show this row is what the page is for — the
             way to the next episode — and the cast is something you read. -->
        <media-seasons
          v-if="type === 'tv' && media?.seasons.length"
          :key="id"
          :show-id="id"
          :seasons="media.seasons"
          :poster="media.poster"
          :show="media"
        />

        <!-- The rest of the series, before the cast: which one comes next is
             the question a film's page is asked most after "is it any good". -->
        <scroll-row v-if="collection && collection.parts.length > 1" :title="collection.name" :to="collectionLink">
          <media-card
            v-for="part in collection.parts"
            :key="part.id"
            :media="part"
            :detail="ui.isDetailed"
            class="shrink-0"
            :style="{ width: ui.rowCard }"
          />
        </scroll-row>

        <cast-row v-if="media?.cast.length" :title="$t('Cast')" :people="media.cast" />

        <!-- Below the cast rather than beside the seasons: it is a grid of
             links a remote walks a row at a time, so on the way to the
             recommendations it costs one press per season, and nothing else
             on the page should have to be reached through it. -->
        <episode-ratings
          v-if="type === 'tv' && media?.seasons.length"
          :key="`ratings-${id}`"
          :show-id="id"
          :seasons="media.seasons"
        />

        <v-lazy v-if="status !== 'pending'" :key="`more-${id}`" :min-height="rowHeight" :options="ahead">
          <media-slider
            :title="$t('More like this')"
            :request="{ path: `/${type}/${id}/recommendations`, type }"
          />
        </v-lazy>
      </div>

      <!-- v-if on the iframe, not just the dialog: v-dialog keeps its content
           mounted after the first close, and YouTube would keep playing. -->
      <v-dialog v-model="trailer" :max-width="tv ? undefined : 1100" :fullscreen="tv">
        <!-- On a television the card is the screen: square, black, no shadow
             and no actions row — Back closes it, which is the one key a remote
             has for the job, and a square opaque layer filling the screen is
             what lets the compositor stop drawing the blurred backdrop under
             it. -->
        <v-card :class="tv ? 'h-full bg-black' : 'overflow-hidden'" :rounded="tv ? '0' : undefined" :flat="tv">
          <iframe
            v-if="trailer"
            :src="`https://www.youtube-nocookie.com/embed/${media?.trailer}?autoplay=1`"
            class="border-0"
            :class="{ 'aspect-video w-full': !tv }"
            :style="{ zoom: 'var(--frame-zoom, 1)', ...frame }"
            allow="autoplay; encrypted-media; fullscreen"
            allowfullscreen
          />
          <v-card-actions v-if="!tv">
            <v-btn :prepend-icon="mdiOpenInNew" size="small" variant="text" @click="openTrailer">
              {{ $t('Open on YouTube') }}
            </v-btn>
            <v-spacer />
            <v-btn size="small" variant="text" @click="trailer = false">
              {{ $t('Close') }}
            </v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>
    </template>
  </div>
</template>
