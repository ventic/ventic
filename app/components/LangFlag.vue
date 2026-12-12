<script lang="ts">
/**
 * Every flag's SVG, shared by every LangFlag and fetched by the first one
 * mounted: the module is a chunk of its own (see `flagSvgs` in nuxt.config),
 * so only a screen that shows a flag ever pays for them.
 */
const svgs = shallowRef<Record<string, string>>()
let loading: Promise<unknown> | undefined

function load() {
  loading ??= import('virtual:flags').then(m => (svgs.value = m.default))
}
</script>

<script lang="ts" setup>
/**
 * A language's flag, or an empty slot the same width so the names beside it
 * still line up — which is also what is drawn for the moment the flags take to
 * arrive. Which flag is `langFlag`'s to say, unless `name` already says it.
 */
const props = withDefaults(defineProps<{ code?: string, name?: string, size?: number }>(), { size: 22 })

const { flags } = useRuntimeConfig().public
const svg = computed(() => {
  const name = props.name ?? langFlag(props.code ?? '', flags)
  return name ? svgs.value?.[name] : undefined
})

load()
</script>

<template>
  <!-- The markup is our own, written at build time from Twemoji — never
       anything a source or a subtitle provider sent. -->
  <!-- eslint-disable-next-line vue/no-v-html -->
  <span v-if="svg" class="inline-flex shrink-0 [&>svg]:size-full" :style="{ width: `${size}px`, height: `${size}px` }" v-html="svg" />
  <span v-else class="inline-block shrink-0" :style="{ width: `${size}px` }" />
</template>
