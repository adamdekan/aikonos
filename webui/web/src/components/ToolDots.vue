<script setup>
// Three pulsing dots: something is in progress.
defineProps({ label: { type: String, required: true } });
</script>

<template>
  <span class="inline-flex items-center gap-1" role="status" :aria-label="label">
    <span
      v-for="n in 3"
      :key="n"
      class="size-1 animate-pulse rounded-full bg-(--text-muted)"
      :style="{ animationDelay: `${(n - 1) * 200}ms` }"
    />
  </span>
</template>
