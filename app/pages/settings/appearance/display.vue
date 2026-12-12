<script setup lang="ts">
import { mdiRestore } from '@mdi/js'

const settings = useSettingsStore()
const ui = useUiStore()

const { locale } = useNuxtApp().$i18n

/**
 * The steps a browser's own zoom offers, which is what this now is on the
 * desktop (see `app.vue`). A list rather than the slider it replaced: a scale is
 * picked once and wants naming, and crossing a 0.05-step slider on a remote is
 * twenty-four presses.
 */
const SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]

const scales = computed(() => {
  const percent = new Intl.NumberFormat(locale.value, { style: 'percent' })
  return SCALES.map(value => ({ value, title: percent.format(value) }))
})

const px = (value: number) => $t('{size} px', { size: value })

const scale = computed({
  // A value the old slider saved need not be on the list, so show the nearest —
  // it becomes one of these exactly as soon as it is touched.
  get: () => SCALES.reduce((a, b) => Math.abs(b - settings.uiScale) < Math.abs(a - settings.uiScale) ? b : a),
  set: (value: number) => (settings.uiScale = value),
})
</script>

<template>
  <div class="flex flex-col gap-6">
    <settings-section :title="$t('Size')" :hint="$t('How big the interface and the posters on the browse pages are.')" :keywords="$t('zoom, scale, bigger, smaller, larger, text size, font size, interface size, thumbnails, cards')">
      <settings-row :label="$t('App scale')">
        <v-select v-model="scale" :items="scales" density="comfortable" hide-details />
      </settings-row>
      <settings-row :label="$t('Poster size')">
        <settings-stepper v-model="ui.cardWidth" :min="110" :max="300" :step="20" :format="px" />
      </settings-row>
      <settings-row :label="$t('Cast size')">
        <settings-stepper v-model="ui.castWidth" :min="100" :max="220" :step="20" :format="px" />
      </settings-row>
    </settings-section>

    <settings-section
      :title="$t('Home')"
      :keywords="$t('suggestions, recommendations, trending, popular, spotlight, banner, clutter')"
    >
      <v-switch
        v-model="ui.homeSuggestions"
        color="primary"
        density="comfortable"
        hide-details
        :label="$t('Show suggestions')"
        :description="$t('The spotlight, Because you watched, and the popular rows. Off, Home lists only what you are watching and new episodes.')"
      />
    </settings-section>

    <settings-section
      :title="$t('Performance')"
      :hint="$t('Worth turning on wherever the app feels slow, most of all on a television or a set-top box, whose graphics chip is a fraction of a laptop\'s.')"
      :keywords="$t('lag, laggy, slow, stutter, smooth, animations, effects, transparency, blur, reduce motion, frame rate, fps')"
    >
      <v-switch
        v-model="settings.reduceEffects"
        color="primary"
        density="comfortable"
        hide-details
        :label="$t('Improve performance')"
        :description="$t('Turns off the effects that cost the most to draw: the background art, the frosted glass behind the sidebar and menus, and the fades and slides that play as things appear or take focus. Everything stays where it was, only still and on solid colour, which is also easier to read from across a room. Loading spinners keep turning.')"
      />
      <p class="text-body-medium opacity-70">
        {{ $t('It helps most when moving around with a remote, where the fades stack up: on the television it was measured on, it went from 3 frames a second to 23. It is on by default there and off everywhere else.') }}
      </p>
    </settings-section>

    <v-expansion-panels variant="accordion" rounded="lg">
      <v-expansion-panel :title="$t('Advanced')">
        <v-expansion-panel-text>
          <p class="text-body-small pb-3 opacity-70">
            <i18n-t keypath="CSS applied on top of the whole app, saved as you type. It is loaded outside every cascade layer, so a plain selector already beats the app's own styles without {important}. Vuetify's palette is available as {variable} and friends." tag="span" scope="global">
              <template #important>
                <code>!important</code>
              </template>
              <template #variable>
                <code>rgb(var(--v-theme-primary))</code>
              </template>
            </i18n-t>
          </p>
          <v-textarea
            v-model="settings.customCss"
            :label="$t('Global CSS')"
            placeholder=".v-toolbar { letter-spacing: 0.5px }"
            rows="8"
            spellcheck="false"
            class="font-mono text-body-small"
            hide-details
          />
          <v-btn
            v-if="settings.customCss"
            :prepend-icon="mdiRestore"
            variant="text"
            size="small"
            class="mt-2"
            @click="settings.customCss = ''"
          >
            {{ $t('Clear') }}
          </v-btn>
        </v-expansion-panel-text>
      </v-expansion-panel>
    </v-expansion-panels>
  </div>
</template>
