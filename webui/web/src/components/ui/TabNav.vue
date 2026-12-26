<script setup>
// Tab strip whose tabs are plain buttons: the active tab lives in the caller
// (often the URL). Scrolls sideways on narrow screens; `vertical` turns it into
// a side rail from the lg breakpoint up.
defineProps({
  items: { type: Array, required: true }, // [{ key, label, icon? }]
  modelValue: { type: String, required: true },
  testidPrefix: { type: String, default: "tab-" },
  vertical: { type: Boolean, default: false },
  label: { type: String, default: "Sections" },
});
const emit = defineEmits(["update:modelValue"]);
</script>

<template>
  <nav
    :aria-label="label"
    :class="[
      'flex shrink-0 gap-1 overflow-x-auto',
      vertical
        ? 'border-b border-default p-2 lg:w-56 lg:flex-col lg:overflow-y-auto lg:border-e lg:border-b-0 lg:p-3'
        : 'border-b border-default px-2 py-1.5 sm:px-4',
    ]"
  >
    <UButton
      v-for="t in items"
      :key="t.key"
      :icon="t.icon"
      :label="t.label"
      color="neutral"
      :variant="t.key === modelValue ? 'soft' : 'ghost'"
      :aria-current="t.key === modelValue ? 'page' : undefined"
      :data-testid="testidPrefix + t.key"
      :class="[
        'shrink-0',
        vertical && 'lg:justify-start',
        t.key === modelValue ? 'text-highlighted' : 'text-muted',
      ]"
      @click="emit('update:modelValue', t.key)"
    />
  </nav>
</template>
