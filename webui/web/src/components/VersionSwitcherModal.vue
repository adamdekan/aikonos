<script setup>
import { ref, watch } from "vue";
import Modal from "./ui/Modal.vue";
import { listVersions, pinVersion, clearPin, decideVersion } from "../api/workflows.js";

const props = defineProps({
  // The whole workflow row; only lineageId/name/version (current/active
  // version)/isOwner are read below.
  workflow: { type: Object, default: null },
  visible: { type: Boolean, default: false },
});

const emit = defineEmits(["close", "changed"]);

const versions = ref([]);
const loading = ref(false);
const loadError = ref(null);

const pinPending = ref(false);
const clearPending = ref(false);
const decidePending = ref(false);
const actionError = ref(null);

// Load versions whenever the modal opens.
watch(
  () => [props.workflow, props.visible],
  async () => {
    if (!props.visible || !props.workflow) return;
    loading.value = true;
    loadError.value = null;
    actionError.value = null;
    try {
      const data = await listVersions(props.workflow.lineageId);
      versions.value = data.versions ?? [];
    } catch (err) {
      loadError.value = err?.message ?? "Failed to load versions";
    } finally {
      loading.value = false;
    }
  },
  { immediate: true },
);

async function pin(version) {
  if (pinPending.value || !props.workflow) return;
  pinPending.value = true;
  actionError.value = null;
  try {
    await pinVersion(props.workflow.lineageId, { version });
    emit("changed");
    emit("close");
  } catch (err) {
    actionError.value = err?.message ?? "Pin failed";
  } finally {
    pinPending.value = false;
  }
}

async function clear() {
  if (clearPending.value || !props.workflow) return;
  clearPending.value = true;
  actionError.value = null;
  try {
    await clearPin(props.workflow.lineageId);
    emit("changed");
    emit("close");
  } catch (err) {
    actionError.value = err?.message ?? "Clear pin failed";
  } finally {
    clearPending.value = false;
  }
}

async function decide(version, approved) {
  if (decidePending.value || !props.workflow) return;
  decidePending.value = true;
  actionError.value = null;
  try {
    await decideVersion(props.workflow.lineageId, { version, approved, reason: "" });
    // Refresh the list in-place so the owner sees the new state immediately.
    const data = await listVersions(props.workflow.lineageId);
    versions.value = data.versions ?? [];
  } catch (err) {
    actionError.value = err?.message ?? "Decision failed";
  } finally {
    decidePending.value = false;
  }
}

function close() {
  emit("close");
}
</script>

<template>
  <Modal :open="visible && !!workflow" :title="`Versions — ${workflow?.name ?? ''}`" @close="close">
    <div data-testid="version-list">
      <p v-if="loading" class="text-sm text-muted">Loading versions…</p>
      <p v-else-if="loadError" class="text-sm text-error" role="alert" data-testid="load-error">
        {{ loadError }}
      </p>
      <p v-else-if="versions.length === 0" class="text-sm text-muted">No versions found.</p>
      <ul v-else class="max-h-96 divide-y divide-default overflow-y-auto rounded-lg border border-default">
        <li
          v-for="v in versions"
          :key="v.version"
          :class="[
            'flex flex-wrap items-center gap-2 px-3 py-2',
            v.version === workflow?.version && 'bg-elevated',
          ]"
          data-testid="version-item"
        >
          <span class="text-sm font-medium">v{{ v.version }}</span>
          <UBadge :color="v.approvalState === 'approved' ? 'success' : 'neutral'">
            {{ v.approvalState }}
          </UBadge>
          <UBadge v-if="v.version === workflow?.version" color="primary">active</UBadge>
          <div class="ms-auto flex gap-2">
            <UButton
              v-if="v.approvalState === 'approved' && v.version !== workflow?.version"
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="pinPending"
              :data-testid="`btn-pin-${v.version}`"
              label="Pin"
              @click="pin(v.version)"
            />
            <template v-if="v.approvalState === 'proposed' && workflow?.isOwner">
              <UButton
                size="sm"
                :disabled="decidePending"
                :data-testid="`btn-approve-${v.version}`"
                label="Approve"
                @click="decide(v.version, true)"
              />
              <UButton
                color="error"
                variant="soft"
                size="sm"
                :disabled="decidePending"
                :data-testid="`btn-reject-${v.version}`"
                label="Reject"
                @click="decide(v.version, false)"
              />
            </template>
          </div>
        </li>
      </ul>
    </div>
    <p v-if="actionError" class="text-sm text-error" role="alert" data-testid="action-error">
      {{ actionError }}
    </p>
    <template #footer>
      <UButton
        color="neutral"
        variant="outline"
        :loading="clearPending"
        data-testid="btn-clear-pin"
        :label="clearPending ? 'Clearing…' : 'Clear pin (use latest)'"
        @click="clear"
      />
      <UButton color="neutral" variant="ghost" label="Close" @click="close" />
    </template>
  </Modal>
</template>
