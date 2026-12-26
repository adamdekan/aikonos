<script setup>
// One question, one destructive answer.
import Modal from "./Modal.vue";

defineOptions({ inheritAttrs: false });

defineProps({
  open:          { type: Boolean, required: true },
  title:         { type: String,  required: true },
  confirmLabel:  { type: String,  default: "Delete" },
  pending:       { type: Boolean, default: false },
  confirmTestid: { type: String,  default: "confirm-delete" },
  cancelTestid:  { type: String,  default: "cancel-delete" },
});
const emit = defineEmits(["confirm", "close"]);
</script>

<template>
  <Modal :open="open" :title="title" :dismissible="!pending" v-bind="$attrs" @close="emit('close')">
    <slot />
    <template #footer>
      <UButton
        color="neutral"
        variant="ghost"
        :disabled="pending"
        :data-testid="cancelTestid"
        @click="emit('close')"
      >
        Cancel
      </UButton>
      <UButton color="error" :loading="pending" :data-testid="confirmTestid" @click="emit('confirm')">
        {{ confirmLabel }}
      </UButton>
    </template>
  </Modal>
</template>
