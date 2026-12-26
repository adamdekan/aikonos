<script setup>
import PageShell from "../components/ui/PageShell.vue";
import { ref, computed, onMounted } from "vue";
import { useRouter } from "vue-router";
import ConfirmDialog from "../components/ui/ConfirmDialog.vue";
import ErrorBanner from "../components/ui/ErrorBanner.vue";
import RunWorkflowModal from "../components/RunWorkflowModal.vue";
import PublishWorkflowDialog from "../components/PublishWorkflowDialog.vue";
import VersionSwitcherModal from "../components/VersionSwitcherModal.vue";
import ForkWorkflowModal from "../components/ForkWorkflowModal.vue";
import { listWorkflows, getWorkflow, deleteWorkflow } from "../api/workflows.js";
import { usePromptStore } from "../store/prompt.js";
import { useAgentsStore } from "../store/agents.js";

const router = useRouter();
const promptStore = usePromptStore();
const agentsStore = useAgentsStore();

// Bound-agent display name: resolved from the agents store, else the bare
// UUID's first 8 chars.
const agentNameById = computed(() => {
  const m = {};
  for (const a of agentsStore.assigned) m[a.id] = a.name;
  return m;
});
function agentLabel(id) {
  return agentNameById.value[id] || String(id).slice(0, 8);
}

const workflows = ref([]);
const error = ref("");
const loading = ref(false);
const nextCursor = ref("");
const sharedUnavailable = ref(false);

// One page per request; post-mutation refreshes reset to page 1 (accumulated
// pages collapse back — acceptable and simple).
const PAGE_SIZE = 50;

// ── Run modal ──────────────────────────────────────────────────────────────────
const runModalVisible = ref(false);
const runModalWorkflow = ref(null);

async function openRunModal(wf) {
  try {
    const data = await getWorkflow(wf.lineageId);
    const definition = data.definitionJson ? JSON.parse(data.definitionJson) : {};
    // Whole row + whole fetch response (data.version wins, matching the prior
    // `data.version ?? wf.version` precedence) + the definition parsed from
    // definitionJson — not a hand-picked field subset (workspace/file-explorer
    // archetype: spread, don't reconstruct).
    runModalWorkflow.value = { ...wf, ...data, definition };
    runModalVisible.value = true;
  } catch (e) {
    error.value = e.message || "Failed to load workflow";
  }
}

function closeRunModal() {
  runModalVisible.value = false;
  runModalWorkflow.value = null;
}

// ── Improve in chat ────────────────────────────────────────────────────────────
// Seeds the prompt store prefill (draft mode — user reviews before sending) with
// the workflow identity + current definition summary + an instruction to use
// workflow_propose when the user agrees on a change, then navigates to /chat.
// WHY prefill not set/auto-submit: improvement is conversational; the user should
// review and adjust the framing before the agent acts.
async function openImproveInChat(wf) {
  try {
    const data = await getWorkflow(wf.lineageId);
    let defSummary = "(no definition)";
    if (data.definitionJson) {
      try {
        defSummary = JSON.stringify(JSON.parse(data.definitionJson), null, 2);
      } catch {
        defSummary = data.definitionJson;
      }
    }
    const message =
      `I want to improve the workflow "${wf.name}" (lineageId: ${wf.lineageId}).\n\n` +
      `Current definition:\n\`\`\`json\n${defSummary}\n\`\`\`\n\n` +
      `Once we agree on what to change, use \`workflow_propose\` to create a proposed version for my approval.`;
    promptStore.setPrefill(message);
    router.push("/chat");
  } catch (e) {
    error.value = e.message || "Failed to load workflow";
  }
}

// ── Publish dialog ─────────────────────────────────────────────────────────────
const publishVisible = ref(false);
const publishWorkflow = ref(null);

function openPublishDialog(wf) {
  publishWorkflow.value = wf;
  publishVisible.value = true;
}

function closePublishDialog() {
  publishVisible.value = false;
  publishWorkflow.value = null;
}

// ── Version switcher ───────────────────────────────────────────────────────────
const versionsModalVisible = ref(false);
const versionsModalWorkflow = ref(null);

function openVersionsModal(wf) {
  versionsModalWorkflow.value = wf;
  versionsModalVisible.value = true;
}

function closeVersionsModal() {
  versionsModalVisible.value = false;
  versionsModalWorkflow.value = null;
}

// ── Fork modal ─────────────────────────────────────────────────────────────────
const forkModalVisible = ref(false);
const forkModalWorkflow = ref(null);

function openForkModal(wf) {
  forkModalWorkflow.value = wf;
  forkModalVisible.value = true;
}

function closeForkModal() {
  forkModalVisible.value = false;
  forkModalWorkflow.value = null;
}

// ── Delete confirm ───────────────────────────────────────────────────────────
// deleteTarget holds the whole workflow row awaiting confirmation; the
// shared-warning condition is derived from visibilityKind at the point of use
// in the template below, not precomputed into a stored field.
const deleteTarget = ref(null);
const deletePending = ref(false);

function openDeleteConfirm(wf) {
  deleteTarget.value = wf;
}

function closeDeleteConfirm() {
  if (deletePending.value) return;
  deleteTarget.value = null;
}

async function confirmDelete() {
  if (!deleteTarget.value) return;
  deletePending.value = true;
  error.value = "";
  try {
    await deleteWorkflow(deleteTarget.value.lineageId);
    deleteTarget.value = null;
    await load();
  } catch (e) {
    error.value = e.message || "Failed to delete workflow";
  } finally {
    deletePending.value = false;
  }
}

// ── Data loading + refresh ─────────────────────────────────────────────────────
async function load() {
  error.value = "";
  loading.value = true;
  try {
    const data = await listWorkflows({ limit: PAGE_SIZE });
    workflows.value = data.workflows ?? [];
    nextCursor.value = data.nextCursor ?? "";
    sharedUnavailable.value = data.sharedUnavailable ?? false;
  } catch (e) {
    error.value = e.message || "Failed to load workflows";
  } finally {
    loading.value = false;
  }
}

async function loadMore() {
  if (!nextCursor.value || loading.value) return;
  loading.value = true;
  try {
    const data = await listWorkflows({ limit: PAGE_SIZE, cursor: nextCursor.value });
    workflows.value = [...workflows.value, ...(data.workflows ?? [])];
    nextCursor.value = data.nextCursor ?? "";
    if (data.sharedUnavailable != null) sharedUnavailable.value = data.sharedUnavailable;
  } catch (e) {
    error.value = e.message || "Failed to load more workflows";
  } finally {
    loading.value = false;
  }
}

// F63: single filter over both lists, case-insensitive plain substring against
// name only — WorkflowSummary carries no description field (no include/-exclude
// grammar — recorded decision). Filters the accumulated loaded pages only; it
// does not fetch further pages to widen the match set.
const nameFilter = ref("");

function matchesNameFilter(w) {
  const q = nameFilter.value.trim().toLowerCase();
  if (!q) return true;
  return (w.name ?? "").toLowerCase().includes(q);
}

// Shared: public (visibilityKind === "shared") and not owned by the viewer.
const sharedWorkflows = computed(() =>
  workflows.value.filter((w) => w.visibilityKind === "shared" && !w.isOwner && matchesNameFilter(w)),
);

// Private: owned by the viewer (includes private + any owned shared).
const privateWorkflows = computed(() =>
  workflows.value.filter((w) => w.isOwner && matchesNameFilter(w)),
);

onMounted(() => {
  load();
  agentsStore.refresh(); // best-effort; store swallows its own errors
});

// Test-only introspection point (Files.vue precedent) — deleteTarget has no
// separate modal component boundary to assert a received prop against, since
// its confirmation UI is inline in this file's own template.
defineExpose({ deleteTarget });
</script>

<template>
  <PageShell title="Workflows" icon="i-lucide-circle-play">
    <ErrorBanner v-if="error" :message="error" />
    <UInput
      v-if="workflows.length > 0"
      v-model="nameFilter"
      icon="i-lucide-search"
      class="w-full sm:w-64"
      data-testid="workflow-filter-input"
      placeholder="Filter workflows by name…"
      aria-label="Filter workflows by name"
    />
    <div
      v-if="loading && workflows.length === 0"
      class="py-8 text-center text-sm text-muted"
      data-testid="loading"
    >
      Loading…
    </div>
    <!-- Persistent banner: shared workflows unreachable (authorization service
         down). Own workflows still render below. -->
    <ErrorBanner
      v-if="sharedUnavailable"
      message="Shared workflows are temporarily unavailable (authorization service unreachable)."
      data-testid="shared-unavailable"
    >
      <template #action>
        <UButton color="neutral" variant="outline" size="sm" data-testid="shared-retry" @click="load">
          Retry
        </UButton>
      </template>
    </ErrorBanner>
    <!-- Shared section -->
    <section v-if="sharedWorkflows.length > 0" class="flex flex-col gap-3">
      <h3 class="text-sm font-semibold text-highlighted">Shared</h3>
      <ul class="flex flex-col gap-2">
        <li
          v-for="wf in sharedWorkflows"
          :key="wf.lineageId"
          class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center rounded-lg border border-default bg-(--bg-elevated)"
          :class="{ 'workflow-card--greyed opacity-60': wf.accessState === 'greyed_out' }"
          data-testid="workflow-card"
        >
          <div class="min-w-0 flex-1">
            <div class="truncate text-sm font-medium text-highlighted">{{ wf.name }}</div>
            <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
              <UBadge>v{{ wf.version }}</UBadge>
              <UBadge>{{ wf.visibilityKind }}</UBadge>
              <UBadge v-if="wf.boundAgentId" class="normal-case" data-testid="bound-agent">
                agent: {{ agentLabel(wf.boundAgentId) }}
              </UBadge>
              <span
                v-if="wf.accessState === 'greyed_out'"
                class="text-xs text-warning"
                data-testid="missing-req"
              >
                needs: {{ (wf.missingRequirements ?? []).join(", ") }}
              </span>
              <span
                v-if="wf.boundAgentId && wf.boundAgentOk === false"
                class="text-xs text-warning"
                data-testid="agent-denied"
              >
                no access to this workflow's agent
              </span>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 sm:justify-end">
            <UButton
              size="sm"
              :disabled="wf.accessState === 'greyed_out' || (!!wf.boundAgentId && wf.boundAgentOk === false)"
              @click="openRunModal(wf)"
            >
              Run
            </UButton>
            <UButton color="neutral" variant="outline" size="sm" @click="openVersionsModal(wf)">
              Versions
            </UButton>
            <UButton color="neutral" variant="outline" size="sm" @click="openForkModal(wf)">
              Fork
            </UButton>
          </div>
        </li>
      </ul>
    </section>
    <!-- Private section -->
    <section v-if="privateWorkflows.length > 0" class="flex flex-col gap-3">
      <h3 class="text-sm font-semibold text-highlighted">Private</h3>
      <ul class="flex flex-col gap-2">
        <li
          v-for="wf in privateWorkflows"
          :key="wf.lineageId"
          class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center rounded-lg border border-default bg-(--bg-elevated)"
          :class="{ 'workflow-card--greyed opacity-60': wf.accessState === 'greyed_out' }"
          data-testid="workflow-card"
        >
          <div class="min-w-0 flex-1">
            <div class="truncate text-sm font-medium text-highlighted">{{ wf.name }}</div>
            <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
              <UBadge>v{{ wf.version }}</UBadge>
              <UBadge :color="wf.visibilityKind === 'shared' ? 'success' : 'neutral'">
                {{ wf.visibilityKind }}
              </UBadge>
              <UBadge v-if="wf.boundAgentId" class="normal-case" data-testid="bound-agent">
                agent: {{ agentLabel(wf.boundAgentId) }}
              </UBadge>
              <span
                v-if="wf.accessState === 'greyed_out'"
                class="text-xs text-warning"
                data-testid="missing-req"
              >
                needs: {{ (wf.missingRequirements ?? []).join(", ") }}
              </span>
              <span
                v-if="wf.boundAgentId && wf.boundAgentOk === false"
                class="text-xs text-warning"
                data-testid="agent-denied"
              >
                no access to this workflow's agent
              </span>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 sm:justify-end">
            <UButton
              size="sm"
              :disabled="wf.accessState === 'greyed_out' || (!!wf.boundAgentId && wf.boundAgentOk === false)"
              @click="openRunModal(wf)"
            >
              Run
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              v-if="wf.isOwner"
              @click="openImproveInChat(wf)"
            >
              Improve
            </UButton>
            <UButton color="neutral" variant="outline" size="sm" @click="openPublishDialog(wf)">
              Publish
            </UButton>
            <UButton color="neutral" variant="outline" size="sm" @click="openVersionsModal(wf)">
              Versions
            </UButton>
            <UButton color="neutral" variant="outline" size="sm" @click="openForkModal(wf)">
              Fork
            </UButton>
            <UButton
              color="error"
              variant="soft"
              size="sm"
              data-testid="btn-delete"
              @click="openDeleteConfirm(wf)"
            >
              Delete
            </UButton>
          </div>
        </li>
      </ul>
    </section>
    <div
      v-if="workflows.length === 0 && !error && !loading"
      class="py-8 text-center text-sm text-muted"
      data-testid="empty-state"
    >
      No workflows yet. Ask the agent to run a task and save it as a workflow.
    </div>
    <UButton
      color="neutral"
      variant="outline"
      size="sm"
      v-if="nextCursor"
      data-testid="load-more"
      :disabled="loading"
      @click="loadMore"
    >
      {{ loading ? "Loading…" : "Load more" }}
    </UButton>
    <div
      v-if="workflows.length > 0 && sharedWorkflows.length === 0 && privateWorkflows.length === 0 && !error"
      class="py-8 text-center text-sm text-muted"
      data-testid="no-matches"
    >
      No workflows match "{{ nameFilter }}".
    </div>
    <RunWorkflowModal :workflow="runModalWorkflow" :visible="runModalVisible" @close="closeRunModal" />
    <PublishWorkflowDialog
      :workflow="publishWorkflow"
      :visible="publishVisible"
      @close="closePublishDialog"
      @published="load"
    />
    <VersionSwitcherModal
      :workflow="versionsModalWorkflow"
      :visible="versionsModalVisible"
      @close="closeVersionsModal"
      @changed="load"
    />
    <ForkWorkflowModal
      :workflow="forkModalWorkflow"
      :visible="forkModalVisible"
      @close="closeForkModal"
      @forked="load"
    />
    <ConfirmDialog
      :open="!!deleteTarget"
      title="Delete workflow"
      :pending="deletePending"
      confirm-testid="btn-delete-confirm"
      data-testid="delete-confirm"
      @confirm="confirmDelete"
      @close="closeDeleteConfirm"
    >
      <template v-if="deleteTarget">
        <p class="text-sm">
          Delete <strong>{{ deleteTarget.name }}</strong>? This removes every version and cannot be undone.
        </p>
        <UAlert
          v-if="deleteTarget.visibilityKind === 'shared'"
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          data-testid="delete-shared-warn"
          description="This workflow is shared — deleting it removes it for everyone in its groups."
        />
      </template>
    </ConfirmDialog>
  </PageShell>
</template>
