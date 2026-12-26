<script setup>
// One sidebar link. The default slot is for a trailing badge.
defineProps({
  to: { type: String, required: true },
  label: { type: String, required: true },
  icon: { type: String, required: true },
  active: { type: Boolean, default: false },
  collapsed: { type: Boolean, default: false },
});
</script>

<template>
  <UButton
    :to="to"
    :icon="icon"
    color="neutral"
    :variant="active ? 'soft' : 'ghost'"
    :square="collapsed"
    :title="label"
    :aria-label="collapsed ? label : undefined"
    :aria-current="active ? 'page' : undefined"
    :class="[
      'nav-item relative',
      active ? 'active bg-accented text-highlighted' : 'text-muted',
      collapsed ? 'mx-auto' : 'w-full justify-start',
    ]"
    :ui="{ leadingIcon: active ? 'text-primary' : '' }"
  >
    <span v-if="!collapsed" class="truncate">{{ label }}</span>
    <slot />
  </UButton>
</template>
