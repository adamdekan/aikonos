<script setup>
const props = defineProps({
  value: { type: Number, required: true },
  max:   { type: Number, default: 4096 },
});
</script>

<template>
  <span :class="['text-xs tabular-nums', value > max ? 'text-error' : 'text-muted']" aria-live="polite"
    >{{ value }} / {{ max }} bytes</span
  >
</template>
