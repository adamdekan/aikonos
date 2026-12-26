<script setup>
import { ref, computed, watch } from "vue";
import { storeToRefs } from "pinia";
import Modal from "./ui/Modal.vue";
import { publishWorkflow } from "../api/workflows.js";
import { useDiscoveryStore } from "../store/discovery.js";

const props = defineProps({
  // The whole workflow row; only lineageId/version are read below.
  workflow: { type: Object, default: null },
  visible: { type: Boolean, default: false },
});

const emit = defineEmits(["close", "published"]);

// ── groups from the shared discovery store ───────────────────────────────────

const discoveryStore = useDiscoveryStore();
const { delegatableGroups: groups, loading: groupsLoading, errors: discoveryErrors } =
  storeToRefs(discoveryStore);
const groupsError = computed(() => discoveryErrors.value.delegatableGroups);

// Refresh on every open so the list is never stale.
watch(
  () => props.visible,
  (val) => { if (val) discoveryStore.refresh(); },
  { immediate: true },
);

// ── selection + submit ────────────────────────────────────────────────────────

const selectedGroupIds = ref([]);
const pending = ref(false);
const error = ref(null);

// Reset selection when dialog opens.
watch(
  () => props.visible,
  (val) => {
    if (val) {
      selectedGroupIds.value = [];
      error.value = null;
    }
  },
);

function toggleGroup(groupId) {
  const idx = selectedGroupIds.value.indexOf(groupId);
  if (idx === -1) {
    selectedGroupIds.value = [...selectedGroupIds.value, groupId];
  } else {
    selectedGroupIds.value = selectedGroupIds.value.filter((id) => id !== groupId);
  }
}

// Display label: strip the "group:" FGA-object prefix the directory returns
// ("group:security-team" → "security-team"). The full id is still sent on submit;
// the broker normalizes either form.
function groupLabel(g) {
  const raw = g.displayName ?? g.groupId ?? "";
  return raw.replace(/^group:/, "");
}

const canSubmit = computed(() => selectedGroupIds.value.length > 0 && !pending.value);

async function submit() {
  if (!canSubmit.value || !props.workflow) return;
  pending.value = true;
  error.value = null;
  try {
    await publishWorkflow(props.workflow.lineageId, {
      version: props.workflow.version,
      groupIds: selectedGroupIds.value,
    });
    emit("published");
    emit("close");
  } catch (err) {
    error.value = err?.message ?? "Publish failed";
  } finally {
    pending.value = false;
  }
}

function close() {
  emit("close");
}
</script>

<template>
  <Modal
    :open="visible && !!workflow"
    title="Publish workflow"
    description="Select the groups to share this workflow with."
    :dismissible="!pending"
    @close="close"
  >
    <div class="flex max-h-80 flex-col gap-3 overflow-y-auto" data-testid="group-list">
      <p v-if="groupsLoading" class="text-sm text-muted">Loading groups…</p>
      <p v-else-if="groupsError" class="text-sm text-error" role="alert">{{ groupsError }}</p>
      <p v-else-if="groups.length === 0" class="text-sm text-muted">No groups available.</p>
      <template v-else>
        <div v-for="g in groups" :key="g.groupId" :data-testid="`group-${g.groupId}`">
          <USwitch
            :label="groupLabel(g)"
            :model-value="selectedGroupIds.includes(g.groupId)"
            @update:model-value="toggleGroup(g.groupId)"
          />
        </div>
      </template>
    </div>
    <p v-if="error" class="text-sm text-error" role="alert" data-testid="pub-error">{{ error }}</p>
    <template #footer>
      <UButton color="neutral" variant="ghost" :disabled="pending" label="Cancel" @click="close" />
      <UButton
        icon="i-lucide-send"
        :loading="pending"
        :disabled="!canSubmit"
        :aria-busy="pending"
        data-testid="btn-publish"
        :label="pending ? 'Publishing…' : 'Publish'"
        @click="submit"
      />
    </template>
  </Modal>
</template>
