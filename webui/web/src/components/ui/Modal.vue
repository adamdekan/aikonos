<script setup>
// UModal with this app's contract: `open` is owned by the caller and `close` is
// a request (Escape, overlay, X). Extra attributes land on the body wrapper.
defineOptions({ inheritAttrs: false });

defineProps({
  open:        { type: Boolean, required: true },
  title:       { type: String,  default: "" },
  description: { type: String,  default: "" },
  size:        { type: String,  default: "default" }, // "default" | "wide"
  // False while a request is in flight that closing would orphan.
  dismissible: { type: Boolean, default: true },
});

const emit = defineEmits(["close"]);
</script>

<template>
  <UModal
    :open="open"
    :title="title"
    :description="description || undefined"
    :dismissible="dismissible"
    :close="dismissible"
    :ui="{ content: size === 'wide' ? 'sm:max-w-3xl' : 'sm:max-w-lg' }"
    @update:open="
      (v) => {
        if (!v) emit('close');
      }
    "
  >
    <template #body>
      <div v-bind="$attrs" class="flex flex-col gap-4">
        <slot />
      </div>
    </template>
    <template v-if="$slots.footer" #footer>
      <slot name="footer" />
    </template>
  </UModal>
</template>
