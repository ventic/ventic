<script setup lang="ts">
import { mdiCheck, mdiEarHearing, mdiRestore } from '@mdi/js'

const settings = useSettingsStore()

/**
 * Languages to auto-pick from: the app's own locale list, which is TMDB's.
 * Subtitle catalogues answer in ISO 639-2 ("slv") and this list is 639-1
 * ("sl"), but nothing here compares codes — the player matches on the *name*
 * both resolve to, which is what already lets an mkv's "ger" and
 * OpenSubtitles' "deu" be the one language (see `langName`).
 *
 * A `v-select` rather than the autocomplete the UI-language picker uses on
 * desktop: it has a typeahead of its own, and a field a remote can't type into
 * is the only kind a television can drive at all (see that page for why).
 */
const { locale, locales } = useNuxtApp().$i18n

const languages = computed(() => {
  const collator = new Intl.Collator(locale.value)
  return locales.value
    .map(l => ({ value: l.code, title: langName(l.code) }))
    .sort((a, b) => collator.compare(a.title, b.title))
})

/**
 * The stored code is whatever last named the language — a track saying "eng",
 * an addon saying "slv", this list saying "en" — so the field has to find its
 * item the way everything else here compares languages: by the name the codes
 * resolve to. Bound to the raw value instead, a player-set "eng" matched no
 * item and the field showed the code itself.
 */
const language = computed({
  get: () => languages.value.find(l => langName(l.value) === langName(settings.subLang))?.value ?? '',
  set: (code: string) => (settings.subLang = code),
})

/** The same for the second line, which starts out as none. */
const secondLanguage = computed({
  get: () => languages.value.find(l => settings.secondSub && langName(l.value) === langName(settings.secondSub))?.value ?? '',
  set: (code: string) => (settings.secondSub = code),
})
const secondLanguages = computed(() => [{ value: '', title: $t('None') }, ...languages.value.filter(l => l.value !== language.value)])

const percent = (value: number) => new Intl.NumberFormat(locale.value, { style: 'percent' }).format(value)

/** Preview frame height. mpv sizes subtitles against a 720-tall window. */
const FRAME = 224

/**
 * The style as the browser can draw it. It is a scale model, not mpv: the same
 * ratios at a quarter of the size, which is what makes "is 60 too big" a
 * question this box can answer.
 */
const cue = computed(() => {
  const s = settings.subs
  const scale = FRAME / 720
  const stroke = s.outline * scale
  return {
    // The stack, not the bare name: this box is the only thing that says what a
    // font choice looks like, and a family the webview hasn't got draws as its
    // default serif rather than as anything you picked. See subtitleFontCss.
    fontFamily: subtitleFontCss(s.font),
    fontSize: `${s.size * scale}px`,
    fontWeight: s.bold ? 700 : 400,
    color: s.color,
    // Centre-drawn stroke behind the glyph, which is how mpv draws its border.
    WebkitTextStroke: stroke > 0 ? `${stroke}px #000` : undefined,
    paintOrder: 'stroke fill',
    backgroundColor: s.background > 0 ? `rgb(0 0 0 / ${s.background})` : 'transparent',
    // sub-pos is measured from the top of the frame, 100 being the bottom, and
    // mpv keeps a margin (sub-margin-y, 34 of 720) below it.
    top: `${s.position}%`,
    transform: `translate(-50%, calc(-100% - ${34 * scale}px))`,
  }
})

/**
 * Whether a provider takes the key in its box — asked as it changes, because a
 * refused key otherwise looks exactly like the provider having nothing to add.
 */
function keyCheck(key: () => string, works: (key: string) => Promise<boolean | null>) {
  const answer = ref<boolean | null>(null)
  watchDebounced(key, async now => {
    answer.value = null
    const said = now ? await works(now) : null
    if (now === key())
      answer.value = said
  }, { debounce: 600, immediate: true })
  return answer
}
const subsourceWorks = keyCheck(() => settings.subsourceKey, subsourceKeyWorks)
const subdlWorks = keyCheck(() => settings.subdlKey, subdlKeyWorks)

/** Two lines, like the subtitles it stands in for. */
const SAMPLE = computed(() => $t('It was the fall that killed him.\nNot the drop — the sudden stop.'))
</script>

<template>
  <div class="flex flex-col gap-8">
    <settings-section
      :title="$t('Choosing subtitles')"
      :hint="$t('Turn subtitles on by themselves whenever a film starts, in the language you pick here.')"
      :keywords="$t('captions, closed captions, CC, SDH, hearing impaired, default subtitle language, OpenSubtitles, turn off subtitles')"
    >
      <v-switch
        v-model="settings.autoSubs"
        :label="$t('Choose subtitles automatically')"
        color="primary"
        hide-details
        density="compact"
      />
      <v-select
        v-model="language"
        :items="languages"
        :label="$t('Subtitle language')"
        :disabled="!settings.autoSubs"
        variant="solo-filled"
        hide-details
        :menu-props="{ maxHeight: 480 }"
      />
      <p class="text-body-medium opacity-70">
        {{ $t('A track already inside the file is used first, then one that came with the download, and only then is OpenSubtitles searched. Picking a different language while watching changes this setting too.') }}
      </p>

      <v-select
        v-model="secondLanguage"
        :items="secondLanguages"
        :label="$t('Second language')"
        :disabled="!settings.autoSubs"
        variant="solo-filled"
        hide-details
        :menu-props="{ maxHeight: 480 }"
      />
      <p class="text-body-medium opacity-70">
        {{ $t('A second line at the top of the picture, for learning a language or for two people who read different ones.') }}
        {{ $t('It never spends a download by itself.') }}
      </p>

      <v-switch
        v-model="settings.subs.hideCaptions"
        :label="$t('Hide sound descriptions')"
        :prepend-icon="mdiEarHearing"
        color="primary"
        hide-details
        density="compact"
        :description="$t('Drops “(electricity buzzing)” and “MAN:” from subtitles written for the hard of hearing.')"
      />
    </settings-section>

    <settings-section
      :title="$t('More subtitles')"
      :hint="$t('OpenSubtitles is built in, with five downloads a day per household. A key of your own adds SubSource, with thousands a day, or SubDL, with 50: make a free account on subsource.net or subdl.com and paste the API key from its account settings here. Keys follow you to your other screens through the sync.')"
      :keywords="$t('SubSource, SubDL, OpenSubtitles, API key, missing subtitles, more languages, subtitle provider, download limit')"
    >
      <tv-field :label="$t('SubSource API key')">
        <v-text-field
          v-model.trim="settings.subsourceKey"
          :label="$t('SubSource API key')"
          variant="solo-filled"
          density="comfortable"
          rounded="lg"
          flat
          autocomplete="off"
          spellcheck="false"
          :append-inner-icon="subsourceWorks ? mdiCheck : undefined"
          :error-messages="subsourceWorks === false ? $t('SubSource refused this key.') : undefined"
          hide-details="auto"
        />
      </tv-field>
      <tv-field :label="$t('SubDL API key')">
        <v-text-field
          v-model.trim="settings.subdlKey"
          :label="$t('SubDL API key')"
          variant="solo-filled"
          density="comfortable"
          rounded="lg"
          flat
          autocomplete="off"
          spellcheck="false"
          :append-inner-icon="subdlWorks ? mdiCheck : undefined"
          :error-messages="subdlWorks === false ? $t('SubDL refused this key.') : undefined"
          hide-details="auto"
        />
      </tv-field>
    </settings-section>

    <settings-section
      :title="$t('Preview')"
      :hint="$t('Roughly what a 720p frame looks like. Changes reach a running player straight away.')"
    >
      <div
        class="relative overflow-hidden rounded-xl bg-gradient-to-br from-#2a3340 via-#141a22 to-#0b0e13"
        :style="{ height: `${FRAME}px` }"
      >
        <span class="absolute left-1/2 max-w-9/10 whitespace-pre-line rounded px-1 text-center leading-tight" :style="cue">{{ SAMPLE }}</span>
      </div>
    </settings-section>

    <settings-section :title="$t('Text')" :keywords="$t('subtitle font, typeface, font size, subtitle size, bigger subtitles, text colour, text color')">
      <v-select v-model="settings.subs.font" :items="SUBTITLE_FONTS" :label="$t('Font')" />

      <settings-row :label="$t('Size')">
        <settings-stepper v-model="settings.subs.size" v-bind="SUBTITLE_STEPS.size" />
      </settings-row>

      <v-switch v-model="settings.subs.bold" :label="$t('Bold')" color="primary" hide-details density="compact" />

      <div class="text-label-medium pt-1 opacity-70">
        {{ $t('Colour') }}
      </div>
      <settings-swatches v-model="settings.subs.color" :colours="SUBTITLE_COLOURS" />
    </settings-section>

    <settings-section
      :title="$t('Legibility')"
      :hint="$t('An outline keeps white text on a white shot readable; a background box does it more bluntly.')"
      :keywords="$t('border, shadow, contrast, readability, background box, subtitle position, move subtitles up, margin')"
    >
      <settings-row :label="$t('Outline')">
        <settings-stepper v-model="settings.subs.outline" v-bind="SUBTITLE_STEPS.outline" />
      </settings-row>
      <settings-row :label="$t('Background')">
        <settings-stepper v-model="settings.subs.background" v-bind="SUBTITLE_STEPS.background" :format="percent" />
      </settings-row>
      <settings-row :label="$t('Vertical position')">
        <settings-stepper v-model="settings.subs.position" v-bind="SUBTITLE_STEPS.position" />
      </settings-row>
    </settings-section>

    <div>
      <v-btn :prepend-icon="mdiRestore" variant="tonal" @click="settings.resetSubs()">
        {{ $t('Reset to mpv defaults') }}
      </v-btn>
    </div>
  </div>
</template>
