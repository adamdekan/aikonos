<script setup>
// UFormField for one control. `group` is for a field that holds several: a
// UFormField would give each of them the same id.
defineProps({
  label:    { type: String,  default: "" },
  error:    { type: String,  default: "" },
  required: { type: Boolean, default: false },
  hint:     { type: String,  default: "" },
  group:    { type: Boolean, default: false },
});
</script>

<template>
  <div
    v-if="group"
    role="group"
    :aria-label="label || undefined"
    class="flex w-full flex-col gap-1.5 text-sm"
  >
    <div v-if="label" class="font-medium text-default">
      {{ label }}<span v-if="required" class="text-error" aria-hidden="true"> *</span>
    </div>
    <p v-if="hint" class="text-muted">{{ hint }}</p>
    <slot />
    <p v-if="error" class="text-error" role="alert">{{ error }}</p>
  </div>
  <UFormField
    v-else
    :label="label || undefined"
    :required="required"
    :description="hint || undefined"
    :error="error || undefined"
  >
    <slot />
    <template v-if="error" #error>
      <span role="alert">{{ error }}</span>
    </template>
  </UFormField>
</template>
