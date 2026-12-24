<script setup lang="ts">
import { mdiChevronLeft, mdiChevronRight } from '@mdi/js'

/**
 * A titled horizontal strip. The arrows page it; a wheel with Shift held, or a
 * trackpad sideways, scrolls it natively — there is no scrollbar to grab.
 *
 * `to` makes the title a link, for a row that is a glimpse of a page of its own
 * (a film's series). A real link rather than a button in the header, so a
 * remote walking down the page meets it as the row's first stop.
 */
const props = defineProps<{ title: string, canLoad?: boolean, to?: string }>()

const emit = defineEmits<{ end: [] }>()

const scroller = ref<HTMLElement | null>(null)
const track = ref<HTMLElement | null>(null)

const atStart = ref(true)
const atEnd = ref(true)
const overflows = ref(false)

/**
 * A right-to-left row starts at its right edge, and the browser counts its
 * `scrollLeft` down from 0 into negative numbers as it goes. Read as left to
 * right, the row sat "at the start" however far it was scrolled and the back
 * arrow never came alive, and each arrow paged the wrong way. Read off `<html
 * dir>` rather than the computed style: it is an attribute read, not a style
 * recalculation per row, and app.vue keeps it in step with the language.
 */
const rtl = ref(false)
const sense = () => (rtl.value ? -1 : 1)

/**
 * Where the row is sitting. Measured here rather than by `useScroll`, which
 * looks on mount and on scroll and nothing else: a row is empty when it mounts,
 * so both arrows came up disabled and stayed that way until it was dragged by
 * hand. The observer on the track is what notices the cards arriving — and the
 * poster size changing, which moves the ends just as much.
 */
function measure() {
  const el = scroller.value
  // Not laid out — hidden, or detached — is not a short row. Read as one, every
  // page that arrived asked for the next: a phone's "More like this" fetched
  // all twelve. The observer measures again once it has a size.
  if (!el?.clientWidth)
    return
  rtl.value = document.documentElement.dir === 'rtl'
  const max = el.scrollWidth - el.clientWidth
  // How far from the start, whichever way the start is.
  const along = el.scrollLeft * sense()
  overflows.value = max > 1
  atStart.value = along < 1
  atEnd.value = along > max - 1
  // Within a few cards of the end of a row that pages — or a row too short to
  // scroll at all — ask for the next page. Here rather than `useInfiniteScroll`,
  // whose `useScroll` measures on mount with a getComputedStyle, a layout forced
  // while the page around it is still being built: one per row, and on the test
  // TV most of a second of a long show's page. Distance from the start either
  // way, since a right-to-left row scrolls into negative numbers.
  if (props.canLoad && along > max - 600)
    emit('end')
}

useResizeObserver([scroller, track], measure)
// A language switched under a row flips it without resizing it.
useMutationObserver(() => document.documentElement, measure, { attributeFilter: ['dir'] })
// A page that has just landed may leave the row as short as it was.
watch(() => props.canLoad, measure, { flush: 'post' })

/**
 * A row that is moving belongs to nobody's pointer. Cards passing under a
 * stationary cursor fire an enter and a leave each, and every one of those
 * mounts the hover overlay's dozen components, moves the backdrop and takes the
 * card out of `content-visibility` — a whole row of that for one flick of the
 * wheel, which is what the flicker and the stutter were.
 *
 * The class goes on the track and not on the scroller: a scroller that ignores
 * the pointer never sees the wheel either, and the page would scroll instead.
 */
const gliding = ref(false)
const settle = useDebounceFn(() => (gliding.value = false), 140)

/**
 * Both only on a screen with a pointer to protect. On a television the class
 * was a style recalc of every card in the row twice per d-pad press — on, and
 * off again 140ms later — for a cursor that does not exist; and measuring on
 * every scroll event is a forced layout on every frame of the d-pad's glide.
 * Nothing measured needs to be known more often than this: the arrows are
 * hidden there, and the next page is asked for 600px early.
 */
const pointer = window.matchMedia('(hover: hover)').matches
const measureSoon = useThrottleFn(measure, 150, true)

useEventListener(scroller, 'scroll', () => {
  measureSoon()
  if (!pointer)
    return
  gliding.value = true
  settle()
}, { passive: true })

// Paging by a fraction of the width leaves a sliver of a poster at each edge and
// the next press compounds it. Whole cards land where the row started: the step
// is a multiple of the pitch, so every stop insets a card by the track's own
// padding, exactly as the first one is.
function page(direction: 1 | -1) {
  const el = scroller.value
  if (!el)
    return

  const gap = 16 // gap-4
  const card = (track.value?.firstElementChild as HTMLElement | null)?.offsetWidth ?? el.clientWidth
  const cards = Math.max(1, Math.floor(el.clientWidth / (card + gap)))
  el.scrollBy({ left: direction * sense() * cards * (card + gap), behavior: 'smooth' })
}
</script>

<template>
  <section class="group/row">
    <div class="flex items-center gap-2 px-4 md:px-6">
      <h2 class="text-title-large">
        <nuxt-link
          v-if="to"
          :to="to"
          class="-mx-1 inline-flex items-center gap-1 rounded-lg px-1 hover:text-primary focus-visible:text-primary"
        >
          {{ title }}
          <v-icon :icon="rtl ? mdiChevronLeft : mdiChevronRight" size="24" />
        </nuxt-link>
        <template v-else>
          {{ title }}
        </template>
      </h2>
      <v-spacer />
      <!-- Shown while anything in the row has focus too, so a remote can see how
           far the row goes. tabindex="-1" keeps them out of the d-pad's way:
           arrowing along the row already scrolls it. Not on a phone: nothing
           there hovers, a thumb swipes the row, and the two invisible buttons
           still took 88px from the title beside them. -->
      <div v-if="overflows" class="hidden gap-1 opacity-0 md:flex transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100">
        <!-- Back, then on: the flex row puts them on the reader's side either
             way, and each chevron points toward where it pages. -->
        <v-btn icon size="small" variant="text" color="on-surface" tabindex="-1" :disabled="atStart" :aria-label="$t('Previous')" @click="page(-1)">
          <v-icon :icon="rtl ? mdiChevronRight : mdiChevronLeft" />
        </v-btn>
        <v-btn icon size="small" variant="text" color="on-surface" tabindex="-1" :disabled="atEnd" :aria-label="$t('Next')" @click="page(1)">
          <v-icon :icon="rtl ? mdiChevronLeft : mdiChevronRight" />
        </v-btn>
      </div>
    </div>

    <!-- No scroll-snap. It re-animates after every wheel notch and again each
         time a page of cards is appended mid-scroll, which is the jerk you feel
         holding Shift — and `page()` already lands where snap wanted to be.
         scroll-px: keeps the focused card off the edge when the d-pad scrolls
         the row to it, and data-dpad-align="start" is where it puts it on a
         television: the row slides under a focus that stays put, rather than
         the focus walking off to the right edge and the row following it.
         data-dpad-zone: the row remembers the card a remote was on, so down
         into it and back up again lands where it left off — the cards, not the
         title link above them, which is why it is here and not on the section.
         overscroll-x-contain: reaching the end of a row must not hand the rest
         of the gesture to the page behind it. -->
    <div ref="scroller" data-dpad-align="start" data-dpad-zone class="overflow-x-auto scroll-px-4 overscroll-x-contain md:scroll-px-6 no-scrollbar">
      <div ref="track" class="w-max flex gap-4 px-4 py-3 md:px-6" :class="{ 'pointer-events-none': gliding }">
        <slot />
      </div>
    </div>
  </section>
</template>
