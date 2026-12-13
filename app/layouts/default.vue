<script setup lang="ts">
// Below `md` the sidebar gives way to a bar along the bottom (AppNav), which is
// where a thumb is and what every phone app does; the sidebar stays a sidebar
// on anything wider. A television gets neither: its rail (TvNav) carries the
// app bar's search and buttons as well, so a remote leaves the page one way.
const { mobile } = useDisplay()
const tv = isTv() === true
</script>

<template>
  <v-app>
    <app-background />
    <tv-nav v-if="tv" />
    <app-drawer v-else-if="!mobile" />

    <!-- Here and not in app.vue, which would also cover the player: `watch.vue`
         is the one page with `layout: false`, so mounting the dialog in a layout
         is the whole of what keeps it from landing over a film — a cast arriving
         from another device included, since that is a navigation to the same
         page. Whether it opens at all is `shouldPrompt` in stores/updates.ts. -->
    <update-dialog />
    <!-- The action sheet a card opens, once for the whole app rather than once per card. -->
    <media-menu />

    <!-- The window never scrolls: the shell is a fixed-height column and each
         page scrolls its own content region, so the chrome stays put. -->
    <v-main class="relative z-1 h-app">
      <!-- The backdrop art is fixed behind this and stays full-bleed; only the
           content is pulled in off the system bars. With the bar along the
           bottom, that bar is what clears the gesture pill, so the column
           itself only insets the top. -->
      <!-- On a television the page starts beside the rail's icons, and a little
           way down from the top edge now that no app bar is holding it there. -->
      <div class="relative flex h-full flex-col" :class="tv ? 'ps-20 pt-4' : mobile ? 'pt-[var(--safe-top)]' : 'safe-inset'">
        <app-bar v-if="!tv" />
        <offline-banner />
        <!-- data-dpad-start: where a remote picks up focus after a navigation,
             so it lands on the page instead of the toolbar above it. -->
        <!-- On a phone the bar along the bottom floats over the page, so the
             page scrolls on underneath it and its frost has something to show;
             `under-nav` gives every scroller the bar's height of room at the
             end (assets/css/layers.css), or its last row would sit behind the
             bar for good. -->
        <div data-dpad-start class="min-h-0 flex-1" :class="mobile && 'under-nav'">
          <slot />
        </div>
        <app-nav v-if="mobile" />
      </div>
    </v-main>
  </v-app>
</template>
