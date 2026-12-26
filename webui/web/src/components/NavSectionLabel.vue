<script setup>
// Heading of a sidebar section, with an optional collapse toggle.
defineProps({
  label: { type: String, required: true },
  collapsible: { type: Boolean, default: false },
  closed: { type: Boolean, default: false },
});
const emit = defineEmits(["toggle"]);
</script>

<template>
  <UButton
    v-if="collapsible"
    size="xs"
    color="neutral"
    variant="link"
    :label="label"
    trailing-icon="i-lucide-chevron-down"
    class="section-label section-label--collapsible w-full justify-between px-2.5 font-semibold text-muted"
    :ui="{ trailingIcon: ['transition-transform', closed && '-rotate-90'] }"
    :aria-expanded="!closed"
    @click="emit('toggle')"
  />
  <div v-else class="section-label px-2.5 py-1 text-xs font-semibold text-muted">{{ label }}</div>
</template>
