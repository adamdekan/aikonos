<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import { listAdminRuns } from "../../api/admin.js";
import DataTable from "../../components/ui/DataTable.vue";

const schedules   = ref([]);
const forbidden   = ref(false);
const loading     = ref(false);
const error       = ref("");
const ownerFilter = ref("");

async function load(owner) {
  loading.value   = true;
  error.value     = "";
  forbidden.value = false;
  try {
    const data = await listAdminRuns(owner || undefined);
    if (data.forbidden) { forbidden.value = true; return; }
    schedules.value = data.schedules ?? [];
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(() => load());

function applyFilter() {
  load(ownerFilter.value.trim() || undefined);
}

function fmt(iso) {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

function badgeColor(state) {
  return { ACTIVE: "success", PAUSED: "warning", COMPLETED: "info", FAILED: "error" }[state] ?? "neutral";
}

// Workflow-mode rows carry a non-empty lineage id and always have an empty
// prompt.
function isWorkflowRow(s) {
  return !!(s.workflowLineageId && s.workflowLineageId.trim() !== "");
}

const TABLE_COLS = [
  { key: "owner",      label: "Owner" },
  { key: "schedule",   label: "Schedule" },
  { key: "prompt",     label: "Prompt" },
  { key: "nextFireAt", label: "Next fire" },
  { key: "state",      label: "State",   width: "150px" },
  { key: "last",       label: "Last" },
];
</script>

<template>
  <PageShell title="Scheduled Runs" icon="i-lucide-circle-play">
    <!-- not-an-admin empty-state -->
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        v-if="error"
        data-testid="error-banner"
      >
        <template #description>{{ error }}</template>
      </UAlert>
      <!-- owner filter -->
      <div class="flex flex-wrap items-center gap-2">
        <UInput
          v-model="ownerFilter"
          placeholder="Filter by owner email…"
          class="min-w-0 flex-1 sm:max-w-72"
          data-testid="owner-filter"
        />
        <UButton icon="i-lucide-search" data-testid="filter-btn" @click="applyFilter">Filter</UButton>
      </div>
      <DataTable
        :columns="TABLE_COLS"
        :rows="schedules"
        :loading="loading"
        empty-text="No scheduled runs."
        :row-attrs="{ 'data-testid': 'run-row' }"
      >
        <template #owner="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ row.owner }}</div>
        </template>
        <template #schedule="{ row }">
          <div class="font-mono text-xs wrap-break-word">
            {{ row.kind === "CRON" ? row.cronExpr : "once" }}
          </div>
        </template>
        <template #prompt="{ row }">
          <div v-if="isWorkflowRow(row)" class="max-w-96 truncate">
            <UBadge color="primary" data-testid="workflow-badge">Workflow</UBadge>
            {{ row.workflowDisplayName || "(deleted workflow)" }}
          </div>
          <div v-else class="max-w-96 truncate" :title="row.prompt">{{ row.prompt }}</div>
        </template>
        <template #nextFireAt="{ row }">
          <div class="text-muted">{{ fmt(row.nextFireAt) }}</div>
        </template>
        <template #state="{ row }">
          <UBadge :color="badgeColor(row.state)">{{ row.state }}</UBadge>
          <UBadge
            v-if="row.delegationRevokedAt"
            color="error"
            :data-testid="`admin-delegation-revoked-${row.id}`"
          >
            revoked
          </UBadge>
          <UBadge
            v-else-if="row.delegationExpiresAt && new Date(row.delegationExpiresAt) <= new Date()"
            color="error"
            :data-testid="`admin-delegation-expired-${row.id}`"
            :title="`Delegation expired ${fmt(row.delegationExpiresAt)}; only the owner can extend it`"
          >
            expired
          </UBadge>
        </template>
        <template #last="{ row }">
          <div class="text-muted" :title="row.lastSummary || ''">
            {{ row.lastStatus || "—" }}<span v-if="row.runCount"> · {{ row.runCount }}×</span>
          </div>
        </template>
      </DataTable>
    </template>
  </PageShell>
</template>
