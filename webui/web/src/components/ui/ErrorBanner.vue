<script setup>
// Convention: persistent load/view failures (a dataset failed to fetch, a
// directory failed to list) use this banner — visible until the underlying
// state clears. Transient action/mutation feedback (a save, delete, or rename
// failed) uses the toast queue (`useToast`) instead — it should not linger.
//
// The `action` slot is optional and lets callers attach a retry control
// without the component knowing about any particular retry mechanism.
defineProps({
  message: { type: String, default: "" },
});
</script>

<template>
  <UAlert
    color="error"
    variant="subtle"
    icon="i-lucide-circle-alert"
    orientation="horizontal"
    role="alert"
    data-testid="error-banner"
  >
    <template #description>
      <slot>{{ message }}</slot>
    </template>
    <template v-if="$slots.action" #actions><slot name="action" /></template>
  </UAlert>
</template>
