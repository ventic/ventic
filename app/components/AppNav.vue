<script setup lang="ts">
import { mdiAccountCircleOutline, mdiAnimationPlayOutline, mdiCalendarMonthOutline, mdiCogOutline, mdiDotsHorizontal, mdiFilmstrip, mdiHeartOutline, mdiHomeOutline, mdiTelevisionClassic, mdiTelevisionPlay, mdiTrayArrowDown } from '@mdi/js'
import { LIBRARY_LISTS } from '~/stores/ui'

/**
 * The phone's navigation: five stops along the bottom, where the thumb already
 * is. The desktop keeps its sidebar; below `md` that sidebar was an overlay
 * behind a hamburger — two taps to anywhere, and a menu nobody could see.
 *
 * Four stops are pages. The fifth is a sheet holding everything the sidebar
 * listed that a bar has no room for, because a bar past five stops is a row of
 * labels nobody can read. Downloads is in there, so the dot on the More tab is
 * what says a download is running.
 */
const downloads = useDownloadsStore()
const profiles = useProfilesStore()
const route = useRoute()
const routeName = useRouteBaseName()

const tabs = computed(() => [
  { title: $t('Home'), icon: mdiHomeOutline, to: localePath('/'), match: ['index'] },
  { title: $t('Movies'), icon: mdiFilmstrip, to: localePath('/movies'), match: ['movies'] },
  { title: $t('TV Shows'), icon: mdiTelevisionClassic, to: localePath('/tv'), match: ['tv'] },
  // One stop for the three lists; the pages switch between themselves.
  { title: $t('Library'), icon: mdiHeartOutline, to: localePath('/favourites'), match: LIBRARY_LISTS.map(l => l.value) },
])

// A child's profile has no Live TV or Downloads to go to (see the profile middleware).
const more = computed(() => [
  { title: $t('Anime'), icon: mdiAnimationPlayOutline, to: localePath('/anime') },
  { title: $t('Calendar'), icon: mdiCalendarMonthOutline, to: localePath('/calendar') },
  ...profiles.current.kids
    ? []
    : [
        { title: $t('Live TV'), icon: mdiTelevisionPlay, to: localePath('/live') },
        { title: $t('Downloads'), icon: mdiTrayArrowDown, to: localePath('/downloads'), badge: downloads.active },
      ],
  { title: $t('Settings'), icon: mdiCogOutline, to: localePath('/settings') },
  { title: $t('Account'), icon: mdiAccountCircleOutline, to: localePath('/settings/account') },
])

const sheet = ref(false)
const name = computed(() => routeName(route) ?? '')
// The two feeds that live in the sheet light the tab up, so the bar always
// says where you are.
const inMore = computed(() => ['anime', 'live', 'calendar'].includes(name.value))

watch(() => route.fullPath, () => (sheet.value = false))

// The bar floats over the page (layouts/default.vue), and every scroller under
// it ends with this much room — measured, because the labels are in whatever
// language the app is, the gesture pill's inset is the phone's to decide, and
// a preset in the CSS box may lift the bar off the edge. From its top to the
// bottom of the page, so a margin under it counts too.
const bar = useTemplateRef('bar')
useResizeObserver(bar, () => {
  const el = bar.value
  if (el?.offsetParent)
    document.documentElement.style.setProperty('--nav-height', `${el.offsetParent.clientHeight - el.offsetTop}px`)
})
onUnmounted(() => document.documentElement.style.removeProperty('--nav-height'))

// `min-w-0` and a pill that gives way: five fixed 64px pills are 360px, which a
// phone set to a larger display size (320dp) can't hold, and More went off the edge.
const TAB = 'flex min-w-0 flex-1 flex-col items-center gap-1 whitespace-nowrap border-0 bg-transparent px-1 pb-2.5 pt-2.5 text-label-medium outline-none transition-colors'
const PILL = 'grid h-8 w-full max-w-16 place-items-center rounded-full transition-colors'
</script>

<template>
  <nav ref="bar" class="panel bottom-bar absolute inset-x-0 bottom-0 z-2 flex pb-[var(--safe-bottom)]">
    <nuxt-link
      v-for="tab in tabs"
      :key="tab.to"
      :to="tab.to"
      :class="[TAB, tab.match.includes(name) ? 'text-primary' : 'text-on-surface opacity-75']"
      :aria-current="tab.match.includes(name) ? 'page' : undefined"
    >
      <span :class="[PILL, tab.match.includes(name) && 'bg-primary/15']">
        <v-icon :icon="tab.icon" size="24" />
      </span>
      {{ tab.title }}
    </nuxt-link>

    <button type="button" :class="[TAB, inMore ? 'text-primary' : 'text-on-surface opacity-75']" @click="sheet = true">
      <span class="relative" :class="[PILL, inMore && 'bg-primary/15']">
        <v-icon :icon="mdiDotsHorizontal" size="24" />
        <span v-if="downloads.active" class="absolute right-4 top-1 size-2 rounded-full bg-primary" />
      </span>
      {{ $t('More') }}
    </button>
  </nav>

  <v-bottom-sheet v-model="sheet">
    <v-card rounded="t-xl" class="pb-[var(--safe-bottom)]">
      <v-list nav class="px-2 py-2">
        <!-- Whose profile this is, and the way to someone else's. -->
        <v-list-item :to="localePath('/profiles')" :title="profileName(profiles.current)" :subtitle="$t('Switch profile')" rounded="full">
          <template #prepend>
            <profile-avatar :profile="profiles.current" :size="40" />
          </template>
        </v-list-item>
        <v-list-item
          v-for="item in more"
          :key="item.to"
          :to="item.to"
          :prepend-icon="item.icon"
          :title="item.title"
          color="primary"
          rounded="full"
        >
          <template v-if="item.badge" #append>
            <v-chip size="x-small" color="primary" :text="String(item.badge)" />
          </template>
        </v-list-item>
      </v-list>
    </v-card>
  </v-bottom-sheet>
</template>
