<script setup>
import { ref, watch } from "vue";
import Modal from "./ui/Modal.vue";
import FormField from "./ui/FormField.vue";
import { forkWorkflow } from "../api/workflows.js";

const props = defineProps({
  // The whole workflow row; only lineageId/name are read below.
  workflow: { type: Object, default: null },
  visible: { type: Boolean, default: false },
});

const emit = defineEmits(["close", "forked"]);

const newName = ref("");
const pending = ref(false);
const error = ref(null);

// Pre-fill the name with "Fork of <original>" when the modal opens.
watch(
  () => [props.workflow, props.visible],
  () => {
    if (!props.visible || !props.workflow) return;
    newName.value = props.workflow.name ? `Fork of ${props.workflow.name}` : "";
    pending.value = false;
    error.value = null;
  },
  { immediate: true },
);

async function submit() {
  if (pending.value || !props.workflow || !newName.value.trim()) return;
  pending.value = true;
  error.value = null;
  try {
    await forkWorkflow(props.workflow.lineageId, { newName: newName.value.trim() });
    emit("forked");
    emit("close");
  } catch (err) {
    error.value = err?.message ?? "Fork failed";
  } finally {
    pending.value = false;
  }
}

function close() {
  emit("close");
}
</script>

<template>
  <Modal :open="visible && !!workflow" title="Fork workflow" :dismissible="!pending" @close="close">
    <p class="text-sm text-muted">
      Create a private copy of <strong class="text-default">{{ workflow?.name }}</strong> that you own.
    </p>
    <FormField label="New name">
      <UInput
        v-model="newName"
        class="w-full"
        placeholder="My fork"
        data-testid="input-fork-name"
        @keydown.enter="submit"
      />
    </FormField>
    <p v-if="error" class="text-sm text-error" role="alert" data-testid="fork-error">{{ error }}</p>
    <template #footer>
      <UButton color="neutral" variant="ghost" :disabled="pending" label="Cancel" @click="close" />
      <UButton
        icon="i-lucide-git-fork"
        :loading="pending"
        :disabled="pending || !newName.trim()"
        :aria-busy="pending"
        data-testid="btn-fork"
        :label="pending ? 'Forking…' : 'Fork'"
        @click="submit"
      />
    </template>
  </Modal>
</template>
