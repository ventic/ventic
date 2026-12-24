<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type { TmdbPage } from '~/utils/tmdb'
import { mdiBookmark, mdiBookmarkOutline, mdiDownloadOffOutline, mdiHeart, mdiHeartOutline, mdiHomeOutline, mdiInformationOutline, mdiPlay, mdiStar } from '@mdi/js'

const ui = useUiStore()
const library = useLibraryStore()
const calendar = useCalendarStore()
const profiles = useProfilesStore()
const { smAndDown } = useDisplay()

// Trending takes no filters, so a child's profile leads with the popular films
// its rating allows instead.
const { data: trending } = useAsyncData(
  'home-trending',
  async () => {
    if (!ui.homeSuggestions)
      return []
    // The cards at the top are the only ones on Home that show their description.
    const lacks = (page: TmdbPage) => page.results.slice(0, 10).some(item => !item.overview)
    const fill = (page: TmdbPage, english: TmdbPage) => {
      const by = new Map(english.results.map(item => [item.id, item.overview]))
      return { ...page, results: page.results.map(item => ({ ...item, overview: item.overview || by.get(item.id) })) }
    }
    const page = await (profiles.current.kids
      ? withEnglish<TmdbPage>('/discover/movie', { sort_by: 'popularity.desc', ...profiles.discover('movie') }, lacks, fill)
      : withEnglish<TmdbPage>('/trending/all/day', undefined, lacks, fill))
    const results = ui.hideUnreleased ? await outAtHome(page.results, 'movie') : page.results
    return results.flatMap(item => toMedia(item, 'movie') ?? [])
  },
  { lazy: true, watch: [() => ui.hideUnreleased, () => ui.homeSuggestions] },
)

/**
 * The five at the top. Backdrop art is the whole point of the panel, so a title
 * without one is passed over rather than shown as a grey box.
 */
const spotlight = computed(() => (trending.value ?? []).filter(m => m.backdrop).slice(0, 5))

const at = ref(0)
const featured = computed(() => spotlight.value[Math.min(at.value, spotlight.value.length - 1)])

// The panel carries its own art; this is the window behind it, blurred down to
// a wash — `ambient` rather than `select` so it never covers a picture the user
// set themselves.
watch(featured, media => media && ui.ambient(media), { immediate: true })

// The film's own wordmark, as its page shows it. All five are looked up and
// preloaded together, so walking the pills swaps one picture for another
// instead of flashing the plain title while each is fetched. A lookup that
// fails leaves that one title as text.
const { data: logos } = useAsyncData('home-logos', async () => {
  const entries = await Promise.all(spotlight.value.map(async m =>
    [`${m.type}${m.id}`, await titleLogo(m).catch(() => null)] as const))
  for (const [, url] of entries) {
    if (url)
      new Image().src = url
  }
  return Object.fromEntries(entries)
}, { lazy: true, watch: [spotlight] })
const logo = computed(() => featured.value && logos.value?.[`${featured.value.type}${featured.value.id}`])
/** A wordmark that would not load, whose place the title in plain type takes. */
const lostLogo = ref('')

// ponytail: no auto-advance. It moves the thing under a remote's focus ring,
// and it is a `useIntervalFn` plus a pause-on-focus rule away if it's missed.

/**
 * A remote's OK on a pill keeps that title and goes to its Play. Focus is what
 * switches the title, so walking back left to Play switched it again at every
 * pill on the way, and only the first title could ever be played from here.
 */
const play = useTemplateRef<ComponentPublicInstance>('play')
function pick(index: number) {
  at.value = index
  if (document.documentElement.classList.contains('dpad'))
    (play.value?.$el as HTMLElement | undefined)?.focus()
}

// A finger flicks the panel to the next title (v-touch) rather than aiming for
// a 6px pill. Touch only, so a mouse and a remote never see it; there is no
// drawer on this page for it to fight with, and a vertical drag still scrolls.
function step(by: number) {
  const n = spotlight.value.length
  if (n)
    at.value = (at.value + by + n) % n
}

// Discover rather than /movie/popular and /tv/popular, which are the same list
// with no filters: the most popular "show" on TMDB was an erotic anime short.
const rows = computed(() => (['movie', 'tv'] as const).map(type => ({
  title: type === 'movie' ? $t('Popular movies') : $t('Popular shows'),
  request: { path: `/discover/${type}`, type, keepReleased: ui.hideUnreleased && type === 'movie', params: { sort_by: 'popularity.desc', ...profiles.discover(type) } },
})))

/**
 * The last title played, for a row of what TMDB recommends after it — the one
 * thing on Home that is about this profile rather than about everybody. A
 * title known only by a placeholder has no name to say it by, and is passed.
 */
const lastPlayed = computed(() => library.history.find(m => m.title !== UNKNOWN_TITLE) ?? null)

// Enough room for a poster row so v-lazy doesn't collapse before it mounts.
const rowHeight = computed(() => Math.round(ui.cardWidth * 1.5) + 92)

/** Every title downloaded to this device, for Home with no network — see `onDevice`. */
const downloads = useDownloadsStore()
const offline = computed(() => !online.value)
/** Everything on Home that TMDB picks rather than this profile: off in Settings, or with no network to ask. */
const suggest = computed(() => !offline.value && ui.homeSuggestions)
const kept = computed(() => [...downloads.onDevice].flatMap(title => library.media[title] ?? []))

/**
 * Each row mounts a row's height before it scrolls in. Mounted only once on
 * screen, the next row did not exist when a remote pressed down to it: the
 * press could only scroll the placeholder up, and a second press was needed
 * to land on it — a dead press per row, all the way down Home.
 *
 * The page's own scroller is the root, not the viewport. A margin only widens
 * the root, and the scroller clips a row below it to nothing before the
 * viewport is ever asked — so with the default root the margin did nothing and
 * every row still mounted only once it was on screen (seen on the TV: down off
 * Popular movies scrolled the page instead of landing on Popular shows). A
 * getter, because `v-intersect` builds its observer on mount, after this ref
 * is set, while the object itself is read during the render before it.
 */
const page = useTemplateRef<HTMLElement>('page')
const ahead = computed(() => ({
  get root() {
    return page.value
  },
  rootMargin: `0px 0px ${rowHeight.value}px 0px`,
}))
</script>

<template>
  <div ref="page" class="h-full overflow-y-auto pb-10">
    <!-- The panel is its own picture rather than a hole onto the app backdrop:
         that one is off entirely in two of the three backdrop modes, and a hero
         with nothing behind it is worse than no hero. -->
    <!-- data-dpad-zone: up out of the rows comes back to the button it left,
         not to whichever one sits above the poster it came from.
         min-h: what the copy takes with the pills on a line of their own, or
         a 360x640 phone loses the rating off the top. -->
    <section v-if="suggest" v-touch="{ left: () => step(1), right: () => step(-1) }" data-dpad-zone class="relative mx-4 mt-2 h-[42vh] min-h-74 overflow-hidden rounded-2xl bg-black/75 md:mx-6 md:h-[56vh]">
      <transition
        enter-active-class="transition-opacity duration-500"
        leave-active-class="transition-opacity duration-500"
        enter-from-class="opacity-0"
        leave-to-class="opacity-0"
      >
        <!-- From md up the art keeps its own 16:9 and sits right, dissolving into
             the panel's ground under the copy: stretched across a 3:1 panel it
             lost half its height, which is where the faces are. A phone is
             narrower than the picture, so there it still fills the panel. Vue
             falls back to -webkit-mask-image itself on a webview before Chrome 120. -->
        <div
          v-if="featured"
          :key="featured.id"
          class="absolute right-0 top-0 h-full w-full md:aspect-video md:w-auto md:max-w-full"
          :style="smAndDown ? undefined : { maskImage: 'linear-gradient(to right, transparent, #000 50%)' }"
        >
          <media-poster :src="backdropUrl(featured.backdrop, 'w1280')" :alt="featured.title" />
        </div>
      </transition>

      <!-- White text on somebody else's photograph: the copy needs its own
           darkness under it, in both directions, whatever the theme is doing.
           From md up the mask already is the sideways half. -->
      <div class="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-black/10" />
      <div class="absolute inset-0 bg-gradient-to-r from-black/80 via-black/25 to-transparent md:hidden" />

      <div v-if="featured" class="relative h-full flex flex-col justify-end gap-2 p-4 text-white md:p-6">
        <div class="flex items-center gap-2">
          <v-chip size="small" :prepend-icon="mdiStar" class="font-medium">
            {{ featured.rating.toFixed(1) }}
          </v-chip>
          <span class="text-label-medium uppercase opacity-80">
            {{ featured.type === 'movie' ? $t('Movie') : $t('TV Show') }} · {{ featured.year || $t('unknown') }}
          </span>
        </div>

        <!-- Both limits, because a wordmark is any shape: a wide one meets the
             width, a stacked one the height, and neither may push the copy up
             out of a TV's 400px panel. And where the panel is still too short
             (a 9:16 phone, where the pills wrap to a line of their own) the
             logo is what gives: min-h-0 lets it shrink, and the description
             is shrink-0, because line-clamp's overflow:hidden otherwise made
             it the only thing in this column that could. -->
        <img
          v-if="logo && logo !== lostLogo"
          :src="logo"
          :alt="featured.title"
          class="mb-1 max-h-20 min-h-0 max-w-[min(28rem,80%)] self-start object-contain drop-shadow-[0_2px_24px_rgba(0,0,0,0.6)] md:max-h-[18vh] xl:max-w-[36rem]"
          @error="lostLogo = logo"
        >
        <h1 v-else class="max-w-3xl text-headline-medium font-bold drop-shadow-[0_2px_24px_rgba(0,0,0,0.6)] md:text-display-small xl:text-display-medium">
          {{ featured.title }}
        </h1>

        <p dir="auto" class="line-clamp-2 max-w-2xl shrink-0 text-body-medium opacity-85 lg:line-clamp-4">
          {{ featured.overview }}
        </p>

        <!-- gap-y: on a phone the pills wrap under the buttons, and a bare
             gap-2 leaves them touching. Four `large` controls come to 372px,
             which is wider than a phone — so below sm they take the normal
             size, and the two icons are one element so a wrap can never leave
             a lone heart on a line of its own. -->
        <div class="flex flex-wrap items-center gap-x-2 gap-y-3 pt-1">
          <v-btn ref="play" :prepend-icon="mdiPlay" :size="smAndDown ? 'default' : 'large'" :to="library.resumeLink(featured)">
            {{ $t('Play') }}
          </v-btn>
          <v-btn :prepend-icon="mdiInformationOutline" :size="smAndDown ? 'default' : 'large'" variant="tonal" color="white" :to="mediaLink(featured)">
            {{ $t('Details') }}
          </v-btn>
          <div class="flex items-center">
            <v-btn v-tooltip="library.inWatchlist(featured) ? $t('Remove from watchlist') : $t('Add to watchlist')" icon variant="text" color="white" :size="smAndDown ? 'default' : 'large'" @click="library.toggleWatchlist(featured)">
              <v-icon :icon="library.inWatchlist(featured) ? mdiBookmark : mdiBookmarkOutline" :color="library.inWatchlist(featured) ? 'primary' : undefined" />
            </v-btn>
            <v-btn v-tooltip="library.isFavourite(featured) ? $t('Remove from favourites') : $t('Favourite')" icon variant="text" color="white" :size="smAndDown ? 'default' : 'large'" @click="library.toggleFavourite(featured)">
              <v-icon :icon="library.isFavourite(featured) ? mdiHeart : mdiHeartOutline" :color="library.isFavourite(featured) ? 'primary' : undefined" />
            </v-btn>
          </div>

          <v-spacer />

          <!-- Pills, not posters: five ringed thumbnails were a second row of
               cards competing with the art. Still 40px buttons, so the d-pad
               reaches them from Play along the same row and a thumb can hit one;
               focus switches the title, OK goes back to its Play (`pick`), and
               the tooltip names it for a mouse. -->
          <div class="flex">
            <button
              v-for="(media, index) in spotlight"
              :key="media.id"
              v-tooltip:top="media.title"
              type="button"
              class="group grid h-10 place-items-center rounded-full border-0 bg-transparent px-1.5"
              :aria-label="media.title"
              :aria-current="index === at"
              @click="pick(index)"
              @focus="at = index"
            >
              <span
                class="h-1.5 rounded-full transition-all duration-300"
                :class="index === at ? 'w-7 bg-white' : 'w-3 bg-white/40 group-hover:bg-white/75 group-focus-visible:bg-white/75'"
              />
            </button>
          </div>
        </div>
      </div>

      <div v-else class="relative h-full flex flex-col justify-end gap-3 p-4 md:p-6">
        <div class="animate-pulse h-10 max-w-md w-2/3 rounded-lg bg-surface-container/60" />
        <div class="animate-pulse h-12 max-w-2xl w-full rounded-lg bg-surface-container/60" />
      </div>
    </section>

    <div class="flex flex-col gap-7" :class="suggest ? 'pt-7' : 'pt-2'">
      <!-- With no network, what is on this device leads — what TMDB would have
           filled the rest with isn't coming (see utils/offline). -->
      <scroll-row v-if="offline && kept.length" :title="$t('On this device')">
        <media-card
          v-for="media in kept"
          :key="`${media.type}-${media.id}`"
          :media="media"
          :detail="ui.isDetailed"
          class="shrink-0"
          :style="{ width: ui.rowCard }"
        />
      </scroll-row>

      <!-- Nothing here to watch and nothing coming: say so, or it is a banner
           over an empty page. The words Movies and Shows use. -->
      <v-empty-state
        v-if="offline && !kept.length && !library.resumeRow.length && !calendar.rows.fresh.length"
        :icon="mdiDownloadOffOutline"
        :title="$t('Nothing downloaded')"
        :text="$t('What you download plays here without a network.')"
      />

      <!-- To the thing itself, not straight into playback: an episode you are
           about to start deserves the page that says what it is, with Play on
           it. A film's card already goes to its own page, which is the same
           answer. Not lazy — it comes out of localStorage, and it's the first
           thing you should see. -->
      <scroll-row v-if="library.resumeRow.length" :title="$t('Continue watching')">
        <media-card
          v-for="entry in library.resumeRow"
          :key="entry.key"
          :media="entry.media"
          :to="entry.season ? episodeLink(entry.media.id, entry.season, entry.episode) : undefined"
          :detail="ui.isDetailed"
          class="shrink-0"
          :style="{ width: ui.rowCard }"
        />
      </scroll-row>

      <!-- Episodes of shows this profile follows that came out this week and
           haven't been watched — the calendar's first row, where it will be
           seen. Each opens its episode's page, as Continue watching does. -->
      <scroll-row v-if="calendar.rows.fresh.length" :title="$t('New episodes')">
        <airing-card
          v-for="a in calendar.rows.fresh"
          :key="`${a.show}-${a.season}-${a.episode}`"
          :airing="a"
          class="shrink-0"
          :style="{ width: ui.rowCard }"
        />
      </scroll-row>

      <v-lazy v-if="suggest && lastPlayed" :min-height="rowHeight" :options="ahead" transition="fade-transition">
        <media-slider
          :key="`${lastPlayed.type}-${lastPlayed.id}`"
          :title="$t('Because you watched {title}', { title: lastPlayed.title })"
          :request="{ path: `/${lastPlayed.type}/${lastPlayed.id}/recommendations`, type: lastPlayed.type }"
        />
      </v-lazy>

      <!-- Suggestions off and nothing of this profile's own to list: say so,
           rather than leave a page with nothing on it. -->
      <v-empty-state
        v-if="!suggest && !offline && !library.resumeRow.length && !calendar.rows.fresh.length"
        :icon="mdiHomeOutline"
        :title="$t('Nothing to carry on with')"
        :text="$t('Suggestions are off, so Home lists only what you are watching.')"
      />

      <!-- Only the rows in view fetch their page; the rest wait until scrolled to. -->
      <v-lazy
        v-for="row in suggest ? rows : []"
        :key="row.title"
        :min-height="rowHeight"
        :options="ahead"
        transition="fade-transition"
      >
        <media-slider :title="row.title" :request="row.request" />
      </v-lazy>
    </div>
  </div>
</template>
