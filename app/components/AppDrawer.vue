<script setup lang="ts">
import { mdiAnimationPlayOutline, mdiCalendarMonthOutline, mdiFilmstrip, mdiHomeOutline, mdiTelevisionClassic, mdiTelevisionPlay } from '@mdi/js'
import { LIBRARY_LISTS } from '~/stores/ui'

/**
 * The desktop's navigation: a permanent sidebar, collapsible to icons. Only
 * mounted from `md` up — a phone has the bar along the bottom instead (AppNav),
 * so there is no overlay here and nothing to open or close.
 */
const ui = useUiStore()
const settings = useSettingsStore()
const profiles = useProfilesStore()

// The browse feeds. Computed rather than a plain array because the labels are
// translated, so the list has to be rebuilt when the language changes — and
// because `localePath` is what the paths would move through if the language
// ever went back into the URL.
const links = computed(() => [
  { title: $t('Home'), icon: mdiHomeOutline, to: localePath('/') },
  { title: $t('Movies'), icon: mdiFilmstrip, to: localePath('/movies') },
  { title: $t('TV Shows'), icon: mdiTelevisionClassic, to: localePath('/tv') },
  { title: $t('Anime'), icon: mdiAnimationPlayOutline, to: localePath('/anime') },
  // Listed even with no playlist configured: the page's own empty state is what
  // says how to fill it, and a feature nobody can see is a feature nobody adds
  // a playlist for. Not on a child's profile, though: nothing on it is rated.
  ...profiles.current.kids ? [] : [{ title: $t('Live TV'), icon: mdiTelevisionPlay, to: localePath('/live') }],
])

// "My stuff" — kept apart from the feeds above. The calendar is the same lists
// looked at by date, so it sits with them.
const library = computed(() => [
  ...LIBRARY_LISTS.map(l => ({ title: l.title(), icon: l.icon, to: localePath(`/${l.value}`) })),
  { title: $t('Calendar'), icon: mdiCalendarMonthOutline, to: localePath('/calendar') },
])

// As wide as the longest name in this language and no wider. A fixed 236 left
// "Home" in English most of a pane of nothing, and is still too narrow for
// Armenian's "Ուղիղ հեռուստատեսություն". Measured from the font rather than
// from the titles' boxes: the list mounts mid-animation when the rail opens,
// and a box then is however wide the drawer happened to be.
const list = useTemplateRef<ComponentPublicInstance>('list')
const needed = ref(0)
const fitted = ref(false)
// Never narrower than a share of the window, though: 180px is a sidebar
// beside 1280px of page and a strip beside 2000px of posters.
const { width: screen } = useDisplay()
const floor = computed(() => Math.min(256, Math.max(180, Math.round(screen.value * 0.11))))
const width = computed(() => Math.min(320, Math.max(floor.value, needed.value)))
function fit() {
  const el = list.value?.$el as HTMLElement | undefined
  const titles = [...el?.querySelectorAll<HTMLElement>('.v-list-item-title') ?? []]
  const item = titles[0]?.closest('.v-list-item')
  if (!el || !item)
    return
  const px = (e: Element, ...props: ('paddingLeft' | 'paddingRight' | 'marginLeft')[]) => {
    const s = getComputedStyle(e)
    return props.reduce((sum, p) => sum + Number.parseFloat(s[p]), 0)
  }
  const font = getComputedStyle(titles[0]!)
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`
  const text = Math.max(...titles.map(t => ctx.measureText(t.textContent ?? '').width))
  // The glass preset floats the drawer 12px in, which is its margin.
  const chrome = px(el.closest('.v-navigation-drawer')!, 'marginLeft')
    + [el.parentElement!, el, item].reduce((sum, e) => sum + px(e, 'paddingLeft', 'paddingRight'), 0)
    + item.querySelector<HTMLElement>('.v-list-item__prepend')!.offsetWidth
  needed.value = Math.ceil(text + chrome)
}
watch([links, library, () => ui.rail, () => ui.panels, () => settings.customCss], () => nextTick(fit))
onMounted(() => {
  fit()
  // The first fit is the drawer's starting width, not a change to animate to.
  requestAnimationFrame(() => fitted.value = true)
  document.fonts.ready.then(fit)
})
</script>

<template>
  <!-- 96px collapsed: M3 Expressive's navigation rail, which names every stop
       under its icon. A bare column of icons leaned on tooltips to say which
       page was which, and a television hides every tooltip (layers.css) — so on
       the set the collapsed sidebar was eight unlabelled pictures.
       --drawer-width is for the glass preset, which floats the open drawer 12px
       in and so has to know how wide it is. -->
  <v-navigation-drawer
    data-dpad-zone="current"
    :rail="ui.rail"
    :rail-width="96"
    :width="width"
    permanent
    class="panel border-none"
    :style="{ '--drawer-width': `${width}px`, ...fitted ? {} : { transition: 'none' } }"
  >
    <!-- The mark sits over the icons below it, in either shape. -->
    <nuxt-link :to="localePath('/')" class="flex items-center gap-3 py-5" :class="ui.rail ? 'justify-center ps-6' : 'ps-[23px] pe-4'">
      <img src="/logo.svg" alt="Ventic" class="size-26px shrink-0">
      <span v-if="!ui.rail" class="text-title-large whitespace-nowrap font-bold">Ventic</span>
    </nuxt-link>

    <!-- The rail. Plain links rather than list items: a list item's title is
         one line beside its icon, and this is a label under one. The pill is
         MD3's active indicator, and hover and focus both light it, because a
         remote never hovers. The rail is no surface (layers.css), so the eye
         measures the column against the window on one side and the page on
         the other: 24px in is what puts it in the middle of the two, as
         clear-panels does for the open drawer. -->
    <nav v-if="ui.rail" class="flex flex-col items-center gap-1 ps-6">
      <template v-for="(group, i) in [links, library]" :key="i">
        <v-divider v-if="i" class="my-2 w-8 flex-none opacity-40" />
        <nuxt-link v-for="link in group" :key="link.to" v-slot="{ href, navigate, isActive }" :to="link.to" custom>
          <a
            :href="href ?? undefined"
            class="group w-full flex flex-col items-center gap-1 rounded-xl py-1.5"
            :aria-current="isActive ? 'page' : undefined"
            @click="navigate"
          >
            <span
              class="h-8 w-14 flex items-center justify-center rounded-full transition-colors duration-200"
              :class="isActive ? 'bg-primary/18 text-primary' : 'group-hover:bg-on-surface/8 group-focus-visible:bg-on-surface/8'"
            >
              <v-icon :icon="link.icon" size="22" />
            </span>
            <span
              class="max-w-full truncate px-0.5 text-label-medium"
              :class="isActive ? 'font-bold' : 'opacity-75 group-hover:opacity-100'"
            >{{ link.title }}</span>
          </a>
        </nuxt-link>
      </template>
    </nav>

    <v-list v-else ref="list" nav density="comfortable" class="px-2">
      <v-list-item
        v-for="link in links"
        :key="link.to"
        :to="link.to"
        :prepend-icon="link.icon"
        :title="link.title"
        color="primary"
        rounded="full"
      />

      <v-divider class="mx-2 my-3 opacity-40" />

      <v-list-item
        v-for="link in library"
        :key="link.to"
        :to="link.to"
        :prepend-icon="link.icon"
        :title="link.title"
        color="primary"
        rounded="full"
      />
    </v-list>
  </v-navigation-drawer>
</template>
