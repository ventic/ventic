<script setup lang="ts">
/**
 * A named control. A slider with its name beside it reads across a room, which
 * the icons these used to carry did not.
 *
 * A control too wide to sit beside its name (three segments on a phone, a
 * stepper at 320px) drops to a line of its own instead of running off the edge:
 * the slot's basis is its own width, so the row wraps exactly when it would
 * have overflowed.
 */
defineProps<{ label: string }>()
</script>

<template>
  <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
    <span class="text-body-medium w-28 shrink-0">{{ label }}</span>
    <div class="max-w-full flex flex-auto">
      <slot />
    </div>
  </div>
</template>
