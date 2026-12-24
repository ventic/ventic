<script setup lang="ts">
import type { LibraryKind, LibrarySort } from '~/utils/library'
import type { Media } from '~/utils/tmdb'
import { mdiChevronDown, mdiFilterOffOutline, mdiSortVariant } from '@mdi/js'
import { LIBRARY_LISTS } from '~/stores/ui'

/**
 * Favourites, the Watchlist and History are the same page three times: a list
 * that is already entirely in localStorage, narrowed and reordered on the way to
 * the grid. Nothing pages in from anywhere, so the layout's loading and error
 * states never fire here.
 *
 * `recent` names the list's own order, which is the default sort and differs per
 * page — added, or last played. `empty` is what the list says before it has
 * anything in it: how it fills, which is the one thing an empty page can teach.
 */
const props = defineProps<{
  title: string
  items: Media[]
  recent: string
  empty: { icon: string, title: string, text: string }
}>()

const { lgAndUp, mobile } = useDisplay()

// On a phone the three lists share one stop on the bar along the bottom, so
// the heading is where you switch between them: a menu of the other two.
const lists = computed(() => LIBRARY_LISTS.map(l => ({ title: l.title(), icon: l.icon, to: localePath(`/${l.value}`) })))

/** The three the sidebar already splits the app into, plus everything. */
const KINDS = computed<{ value: LibraryKind, title: string }[]>(() => [
  { value: 'all', title: $t('All') },
  { value: 'movie', title: $t('Movies') },
  { value: 'tv', title: $t('TV Shows') },
  { value: 'anime', title: $t('Anime') },
])

const query = ref('')
const kind = ref<LibraryKind>('all')
const sort = ref<LibrarySort>('recent')
const reverse = ref(false)

// Each option leads with its useful end, so one Reverse toggle covers direction
// for all of them and no label has to lie about which way it is pointing.
const sorts = computed(() => [
  { value: 'recent', title: props.recent },
  { value: 'title', title: $t('Title') },
  { value: 'year', title: $t('Year') },
  { value: 'rating', title: $t('Rating') },
])

const shown = computed(() => arrange(props.items, {
  query: query.value,
  kind: kind.value,
  sort: sort.value,
  reverse: reverse.value,
}))

// Drawn a screenful or two ahead of the scrolling, like the browse pages: a list
// brought in from another app is thousands long, and four thousand cards at once
// held a phone still for seconds.
const STEP = 120
const count = ref(STEP)
watch([query, kind, sort, reverse], () => (count.value = STEP))
const drawn = computed(() => shown.value.slice(0, count.value))

// What the filter button counts: with the sheet shut, a filter left on from a
// moment ago is otherwise invisible. Only what is actually behind the button —
// where the chips are up, the bucket is on the bar for anyone to see.
const active = computed(() =>
  (query.value.trim() ? 1 : 0)
  + (!lgAndUp.value && kind.value !== 'all' ? 1 : 0)
  + (sort.value === 'recent' && !reverse.value ? 0 : 1))
</script>

<template>
  <div class="flex h-full flex-col">
    <!-- Measured, not guessed: title and chips 370, search 192, sort 160,
         Reverse 105, poster slider 160, layout toggle 84, six gaps — 1119, so
         1150 with a little slack. The two regimes agree on it, because the
         width the chips take below lg is the width the Show select takes back
         above it. -->
    <options-bar :active="active" :needs="1150">
      <div class="flex min-w-0 items-center gap-4">
        <button
          v-if="mobile"
          type="button"
          class="flex shrink-0 items-center gap-1 border-0 rounded-lg bg-transparent p-0 text-title-large text-on-surface"
          :aria-label="$t('Switch list')"
        >
          {{ title }}
          <v-icon :icon="mdiChevronDown" size="22" class="opacity-70" />
          <v-menu activator="parent">
            <v-list nav density="comfortable">
              <v-list-item
                v-for="list in lists"
                :key="list.to"
                :to="list.to"
                :prepend-icon="list.icon"
                :title="list.title"
                :active="list.title === title"
                color="primary"
                rounded="lg"
              />
            </v-list>
          </v-menu>
        </button>
        <h1 v-else class="text-title-large shrink-0">
          {{ title }}
        </h1>

        <!-- Chips from lg up, where a remote reaches a bucket in one press —
             a television is 1280 wide, so it gets them. Below that they'd crowd
             the bar on their own, so the same choice moves into the filters as
             a dropdown; MediaBrowser does exactly this with its categories. -->
        <v-chip-group
          v-if="lgAndUp"
          v-model="kind"
          mandatory
          selected-class="bg-primary text-on-primary font-medium"
        >
          <v-chip
            v-for="option in KINDS"
            :key="option.value"
            :value="option.value"
            :text="option.title"
            size="small"
          />
        </v-chip-group>
      </div>

      <!-- Inline on a wide window, in a bottom sheet on a phone. The `md:`
           widths are the bar's; in the sheet each one takes the full row. -->
      <template #filters>
        <v-select
          v-if="!lgAndUp"
          v-model="kind"
          :items="KINDS"
          item-title="title"
          item-value="value"
          :label="$t('Show')"
          class="w-40 shrink-0"
        />

        <search-field
          v-model="query"
          :placeholder="$t('Filter by title')"
          class="w-48 shrink-0"
        />

        <v-select
          v-model="sort"
          :items="sorts"
          item-title="title"
          item-value="value"
          :label="$t('Sort by')"
          class="w-52 shrink-0"
        />

        <v-btn
          :prepend-icon="mdiSortVariant"
          :variant="reverse ? 'tonal' : 'text'"
          :color="reverse ? 'primary' : 'on-surface'"
          class="shrink-0"
          @click="reverse = !reverse"
        >
          {{ $t('Reverse') }}
        </v-btn>
      </template>
    </options-bar>

    <div class="min-h-0 flex-1">
      <!-- A long way ahead: held down, a remote crosses twenty rows a second,
           and a row that isn't drawn yet is one it stops at. -->
      <media-layout
        :items="drawn"
        :pending="false"
        :done="drawn.length === shown.length"
        :ahead="3000"
        @load="count += STEP"
      >
        <!-- Two different nothings: a list with nothing in it yet, and a
             filter that has narrowed a full one down to none. -->
        <template #empty>
          <div v-if="!items.length" class="max-w-md flex flex-col items-center gap-3 text-center">
            <v-icon :icon="empty.icon" size="48" class="opacity-30" />
            <h2 class="text-title-large">
              {{ empty.title }}
            </h2>
            <p class="text-body-medium opacity-70">
              {{ empty.text }}
            </p>
          </div>
          <template v-else>
            <v-icon :icon="mdiFilterOffOutline" size="40" class="opacity-30" />
            <span class="text-body-medium opacity-70">{{ $t('Nothing matches.') }}</span>
          </template>
        </template>
      </media-layout>
    </div>
  </div>
</template>
