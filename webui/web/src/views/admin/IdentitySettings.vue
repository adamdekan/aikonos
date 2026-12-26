<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import { get, put } from "../../api/client.js";
import { listAgents, listMcpConnections } from "../../api/admin.js";
import DataTable from "../../components/ui/DataTable.vue";
import { fmtTimeHistory, normalizeEvent } from "../../components/audit/audit-format.js";

// Identity enforcement switches (audit | enforce) and the AG-02 would-deny
// feed: admins fix grants from it before flipping the user bound to enforce.
const MODES = [
  {
    key: "identity.enforce_user_bound",
    testid: "identity-user-bound",
    label: "Bound agents by their user",
    help: "Enforce: an agent may only use a skill or MCP connector the person it acts for may use. Audit: record would-deny events below and allow.",
  },
  {
    key: "identity.obo",
    testid: "identity-obo",
    label: "On-behalf-of checks",
    help: "Enforce: deny capability tokens, grants, api keys and schedules whose subject or actor is missing or does not match the task.",
  },
];
const FEED_COLS = [
  { key: "time", label: "Time" },
  { key: "user", label: "User" },
  { key: "agent", label: "Agent" },
  { key: "target", label: "Connector / tool" },
  { key: "stage", label: "Stage" },
];
const WOULD_DENY_EVENT = "aikonos.broker.user_bound.would_deny";

const enforce   = ref({});
const saving    = ref({});
const errors    = ref({});
const forbidden = ref(false);
const loading   = ref(false);
const events    = ref([]);
const eventsErr = ref("");
// id → name for the feed's agent and connector columns; best effort, the raw
// id shows (and stays in the tooltip) when a name is not known.
const names     = ref({});

async function loadEvents() {
  eventsErr.value = "";
  try {
    const resp = await get(`/admin/audit/query?event_type=${encodeURIComponent(WOULD_DENY_EVENT)}&limit=50`);
    events.value = (resp?.events ?? []).map(normalizeEvent);
  } catch (e) {
    eventsErr.value = String(e).replace(/^Error:\s*/, "");
  }
}

onMounted(async () => {
  loading.value = true;
  try {
    const resp = await get("/admin/config");
    if (resp.forbidden) { forbidden.value = true; return; }
    for (const e of resp.entries ?? []) {
      if (MODES.some((m) => m.key === e.key)) enforce.value[e.key] = e.value === "enforce";
    }
    await Promise.all([loadEvents(), loadNames()]);
  } finally {
    loading.value = false;
  }
});

async function toggle(key, on) {
  saving.value[key] = true;
  errors.value[key] = "";
  try {
    await put("/admin/config", { body: { key, value: on ? "enforce" : "audit" } });
    enforce.value[key] = on;
  } catch (err) {
    errors.value[key] = String(err).replace(/^Error:\s*/, "");
  } finally {
    saving.value[key] = false;
  }
}

async function loadNames() {
  const [agents, conns] = await Promise.all([
    listAgents().catch(() => ({})),
    listMcpConnections().catch(() => ({})),
  ]);
  const m = {};
  for (const a of agents?.agents ?? []) m[a.id] = a.name;
  for (const c of conns?.connections ?? []) m[c.id] = c.name;
  names.value = m;
}

function ctx(ev) { return ev.context || {}; }
function nameOf(id) { return (id && names.value[id]) || id || ""; }
function userOf(ev) { return (ctx(ev).user || "").replace(/^user:/, ""); }
</script>

<template>
  <PageShell title="Identity enforcement" icon="i-lucide-shield">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <div v-else-if="loading" class="flex justify-center py-8">
      <UIcon
        name="i-lucide-loader-circle"
        class="size-5 animate-spin text-muted"
        aria-label="Loading"
      />
    </div>
    <template v-else>
      <div class="divide-y divide-default rounded-lg border border-default bg-(--bg-elevated)">
        <div v-for="m in MODES" :key="m.key" class="flex items-start justify-between gap-6 p-4">
          <div class="flex min-w-0 flex-col gap-0.5 text-sm">
            <span class="font-medium text-highlighted">{{ m.label }}</span>
            <span class="font-mono text-xs break-all text-muted"
              >{{ m.key }} = {{ enforce[m.key] ? "enforce" : "audit" }}</span
            >
            <span class="max-w-prose text-muted">{{ m.help }}</span>
            <span v-if="errors[m.key]" :data-testid="`${m.testid}-error`" class="text-error">{{
              errors[m.key]
            }}</span>
          </div>
          <USwitch
            :model-value="!!enforce[m.key]"
            :disabled="saving[m.key]"
            :aria-label="m.label"
            :data-testid="`${m.testid}-toggle`"
            @update:model-value="toggle(m.key, $event)"
          />
        </div>
      </div>
      <div class="mt-2 flex items-center justify-between">
        <h3 class="text-sm font-semibold text-highlighted">Would-deny events</h3>
        <UButton color="neutral" variant="ghost" data-testid="would-deny-refresh" @click="loadEvents">
          Refresh
        </UButton>
      </div>
      <p class="max-w-prose text-sm text-muted">
        Calls the user bound would refuse once enforced. Grant the user the skill or the connector (MCP
        connections → Access), or mark the agent as a service agent, then enforce.
      </p>
      <p v-if="eventsErr" class="text-sm text-error">{{ eventsErr }}</p>
      <p v-else-if="!events.length" data-testid="would-deny-empty" class="text-muted">
        No would-deny events.
      </p>
      <DataTable
        v-else
        :columns="FEED_COLS"
        :rows="events"
        :row-attrs="{ 'data-testid': 'would-deny-row' }"
      >
        <template #time="{ row }">
          <span class="whitespace-nowrap" data-testid="would-deny-time">{{ fmtTimeHistory(row) }}</span>
        </template>
        <template #user="{ row }">
          <span class="font-mono text-xs wrap-break-word">{{ userOf(row) }}</span>
        </template>
        <template #agent="{ row }">
          <span :title="ctx(row).agent" data-testid="would-deny-agent">{{ nameOf(ctx(row).agent) }}</span>
        </template>
        <template #target="{ row }">
          <span :title="ctx(row).connector || ctx(row).tool_id" data-testid="would-deny-target">{{
            nameOf(ctx(row).connector) || ctx(row).tool_id
          }}</span>
        </template>
        <template #stage="{ row }">{{ ctx(row).stage }}</template>
      </DataTable>
    </template>
  </PageShell>
</template>
