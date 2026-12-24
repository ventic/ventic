<script setup lang="ts">
import { mdiAnimationPlayOutline, mdiCalendarMonthOutline, mdiCogOutline, mdiFilmstrip, mdiHomeOutline, mdiMagnify, mdiTelevisionClassic, mdiTelevisionPlay, mdiTrayArrowDown, mdiUpdate } from '@mdi/js'
import { LIBRARY_LISTS } from '~/stores/ui'

/**
 * A television's navigation: one rail down the left edge holding every stop,
 * search and settings included, so there is no app bar above the page at all.
 *
 * That bar was where a remote got lost. Up off the first row of any page landed
 * in a strip of a menu button, a back button the remote already has, a search
 * box and three icons — and right along it from the box went to whichever
 * poster happened to be level with it. Here every way off the page leads to the
 * same place: left. The rail is 80px of icons while the page has focus and opens
 * to show their names the moment it takes it, over the page rather than beside
 * it, so the page underneath never reflows. Entered from the page, focus lands on
 * the page that is open (`data-dpad-zone="current"`, plugins/dpad.client.ts), not
 * on whichever icon happens to be level with the poster it came from — and right
 * goes back to that poster.
 *
 * All of it is CSS on `:focus-within`, so opening the rail costs no render.
 */
const downloads = useDownloadsStore()
const updates = useUpdatesStore()
const profiles = useProfilesStore()

const groups = computed(() => [
  [{ title: $t('Search'), icon: mdiMagnify, to: localePath('/search') }],
  [
    { title: $t('Home'), icon: mdiHomeOutline, to: localePath('/') },
    { title: $t('Movies'), icon: mdiFilmstrip, to: localePath('/movies') },
    { title: $t('TV Shows'), icon: mdiTelevisionClassic, to: localePath('/tv') },
    { title: $t('Anime'), icon: mdiAnimationPlayOutline, to: localePath('/anime') },
    // Not on a child's profile: nothing on it is rated (see AppDrawer).
    ...profiles.current.kids ? [] : [{ title: $t('Live TV'), icon: mdiTelevisionPlay, to: localePath('/live') }],
  ],
  [
    ...LIBRARY_LISTS.map(l => ({ title: l.title(), icon: l.icon, to: localePath(`/${l.value}`) })),
    { title: $t('Calendar'), icon: mdiCalendarMonthOutline, to: localePath('/calendar') },
  ],
])

/** What the app bar carried on every other screen, at the foot of the rail. */
const tools = computed(() => [
  // Only while there is something to say, as in the app bar.
  ...updates.available && !updates.dismissed
    ? [{ title: $t('Ventic {version} is out', { version: updates.available.version }), icon: mdiUpdate, to: localePath('/settings/about'), dot: true }]
    : [],
  ...profiles.current.kids ? [] : [{ title: $t('Downloads'), icon: mdiTrayArrowDown, to: localePath('/downloads'), count: downloads.active }],
  { title: $t('Settings'), icon: mdiCogOutline, to: localePath('/settings') },
])

// One look for every stop: a pill that is the accent while it is the open page,
// and fills solid — the same as every other control a remote stands on — while
// it has focus. The label is only there while the rail is open.
const ITEM = 'relative flex h-10 shrink-0 items-center gap-4 rounded-full px-4 outline-none focus:!bg-on-surface focus:!text-surface'
const LABEL = 'hidden min-w-0 truncate text-title-small group-focus-within/nav:block'
</script>

<template>
  <div class="group/nav">
    <!-- data-dpad-drawer: beside the page, so up and down from the page never
         land in it (plugins/dpad.client.ts) — only left does. -->
    <nav
      data-dpad-drawer
      data-dpad-zone="current"
      class="fixed inset-y-0 start-0 z-5 w-20 flex flex-col gap-1 overflow-y-auto overflow-x-hidden px-3 py-4 no-scrollbar group-focus-within/nav:w-64 group-focus-within/nav:bg-surface-container"
    >
      <template v-for="(group, i) in groups" :key="i">
        <v-divider v-if="i" class="mx-3 my-1.5 flex-none opacity-30" />
        <nuxt-link v-for="link in group" :key="link.to" v-slot="{ href, navigate, isActive }" :to="link.to" custom>
          <a
            :href="href ?? undefined"
            :class="[ITEM, isActive ? 'bg-primary/18 text-primary' : 'text-on-surface']"
            :aria-current="isActive ? 'page' : undefined"
            :aria-label="link.title"
            @click="navigate"
          >
            <v-icon :icon="link.icon" size="22" class="shrink-0" />
            <span :class="LABEL">{{ link.title }}</span>
          </a>
        </nuxt-link>
      </template>

      <div class="mt-auto" />

      <nuxt-link v-for="link in tools" :key="link.to" v-slot="{ href, navigate, isActive }" :to="link.to" custom>
        <a
          :href="href ?? undefined"
          :class="[ITEM, isActive ? 'bg-primary/18 text-primary' : 'text-on-surface']"
          :aria-current="isActive ? 'page' : undefined"
          :aria-label="link.title"
          @click="navigate"
        >
          <v-icon :icon="link.icon" size="22" class="shrink-0" />
          <span v-if="link.dot || link.count" class="absolute start-8 top-1.5 size-2.5 rounded-full bg-primary" />
          <span :class="LABEL">{{ link.title }}</span>
          <span v-if="link.count" class="ms-auto hidden text-label-large tabular-nums group-focus-within/nav:block">{{ link.count }}</span>
        </a>
      </nuxt-link>

      <!-- Whose library this is, and the way to someone else's. -->
      <nuxt-link v-slot="{ href, navigate, isActive }" :to="localePath('/profiles')" custom>
        <a
          :href="href ?? undefined"
          class="h-11 px-2.5" :class="[ITEM, isActive ? 'bg-primary/18' : 'text-on-surface']"
          :aria-current="isActive ? 'page' : undefined"
          :aria-label="profileName(profiles.current)"
          @click="navigate"
        >
          <profile-avatar :profile="profiles.current" :size="30" class="shrink-0" />
          <span :class="LABEL">{{ profileName(profiles.current) }}</span>
        </a>
      </nuxt-link>
    </nav>

    <!-- The page dims beside the open rail, so the names read as a menu laid
         over it rather than as more of the page. -->
    <div class="pointer-events-none fixed inset-y-0 start-64 z-4 hidden w-48 from-surface-container to-transparent bg-gradient-to-r group-focus-within/nav:block rtl:bg-gradient-to-l" />
  </div>
</template>
