<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import {
  listSpendCaps,
  setSpendCap,
  deleteSpendCap,
  getSpendSummary,
  listMembers,
  listAgents,
} from "../../api/admin.js";
import { toMicros, fmtAmount } from "../../lib/money.js";
import DataTable from "../../components/ui/DataTable.vue";
import ErrorBanner from "../../components/ui/ErrorBanner.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const forbidden = ref(false);
const loading   = ref(false);
// Persistent load failure -> ErrorBanner (F34). Action-level failures (a
// single set/delete call) surface as a toast instead, matching the RateLimits
// convention this view mirrors.
const loadError = ref("");

const summary = ref({ orgSpendMicros: 0, orgCapMicros: 0, users: [], agents: [] });
const caps    = ref([]);   // raw cap rows — carries the `id` needed to delete
const members = ref([]);
const agents  = ref([]);

// org cap form
const orgCapInput = ref("");

// user cap form
const userSubject  = ref("");
const userCapInput = ref("");

// agent cap form
const agentId       = ref("");
const agentCapInput = ref("");

async function load() {
  loading.value   = true;
  loadError.value = "";
  forbidden.value = false;
  try {
    const [sumData, capsData, memberData, agentData] = await Promise.all([
      getSpendSummary(),
      listSpendCaps(),
      listMembers().catch(() => ({ members: [] })),
      listAgents().catch(() => ({ agents: [] })),
    ]);
    if (sumData.forbidden || capsData.forbidden) { forbidden.value = true; return; }
    summary.value = {
      orgSpendMicros: sumData.orgSpendMicros ?? 0,
      orgCapMicros:   sumData.orgCapMicros ?? 0,
      users:          sumData.users ?? [],
      agents:         sumData.agents ?? [],
    };
    caps.value    = capsData.caps ?? [];
    members.value = memberData.members ?? [];
    agents.value  = agentData.agents ?? [];
  } catch (e) {
    loadError.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function capId(scope, subjectId) {
  const row = caps.value.find((c) => c.scope === scope && c.subjectId === subjectId);
  return row ? row.id : null;
}

// pctUsed returns null when no cap is set (blank in the UI) instead of a
// misleading 0%/divide-by-zero.
function pctUsed(spendMicros, capMicros) {
  if (!capMicros) return null;
  return Math.min(100, Math.round(((spendMicros ?? 0) / capMicros) * 100));
}

async function saveOrgCap() {
  const amount = Number(orgCapInput.value);
  if (orgCapInput.value === "" || isNaN(amount) || amount <= 0) {
    toast("error", "Org cap must be a positive amount.");
    return;
  }
  try {
    const resp = await setSpendCap({ scope: "org", subjectId: "", capMicros: toMicros(amount) });
    if (resp.forbidden) { toast("error", resp.error || "You are not a tenant admin."); return; }
    orgCapInput.value = "";
    toast("ok", "Org cap set.");
    await load();
  } catch (e) {
    toast("error", e.message);
  }
}

async function clearOrgCap() {
  const id = capId("org", "");
  if (!id) return;
  try {
    const resp = await deleteSpendCap(id);
    if (resp.forbidden) { toast("error", resp.error || "You are not a tenant admin."); return; }
    toast("ok", "Org cap cleared.");
    await load();
  } catch (e) {
    toast("error", e.message);
  }
}

async function saveUserCap() {
  const subjectId = userSubject.value.trim();
  const amount = parseFloat(userCapInput.value);
  if (!subjectId) { toast("error", "Pick or enter a user."); return; }
  if (isNaN(amount) || amount <= 0) { toast("error", "Cap must be a positive amount."); return; }
  try {
    const resp = await setSpendCap({ scope: "user", subjectId, capMicros: toMicros(amount) });
    if (resp.forbidden) { toast("error", resp.error || "You are not a tenant admin."); return; }
    userSubject.value  = "";
    userCapInput.value = "";
    toast("ok", "User cap set.");
    await load();
  } catch (e) {
    toast("error", e.message);
  }
}

async function removeUserCap(row) {
  const id = capId("user", row.userId);
  if (!id) return;
  try {
    const resp = await deleteSpendCap(id);
    if (resp.forbidden) { toast("error", resp.error || "You are not a tenant admin."); return; }
    toast("ok", "User cap removed.");
    await load();
  } catch (e) {
    toast("error", e.message);
  }
}

async function saveAgentCap() {
  const subjectId = agentId.value.trim();
  const amount = parseFloat(agentCapInput.value);
  if (!subjectId) { toast("error", "Pick or enter an agent."); return; }
  if (isNaN(amount) || amount <= 0) { toast("error", "Cap must be a positive amount."); return; }
  try {
    const resp = await setSpendCap({ scope: "agent", subjectId, capMicros: toMicros(amount) });
    if (resp.forbidden) { toast("error", resp.error || "You are not a tenant admin."); return; }
    agentId.value       = "";
    agentCapInput.value = "";
    toast("ok", "Agent cap set.");
    await load();
  } catch (e) {
    toast("error", e.message);
  }
}

async function removeAgentCap(row) {
  const id = capId("agent", row.agentId);
  if (!id) return;
  try {
    const resp = await deleteSpendCap(id);
    if (resp.forbidden) { toast("error", resp.error || "You are not a tenant admin."); return; }
    toast("ok", "Agent cap removed.");
    await load();
  } catch (e) {
    toast("error", e.message);
  }
}

const USER_COLS = [
  { key: "userId",      label: "User" },
  { key: "spendMicros", label: "Spend" },
  { key: "capMicros",   label: "Cap" },
  { key: "_pct",         label: "% Used", width: "120px" },
  { key: "_actions",     label: "",       width: "90px" },
];

const AGENT_COLS = [
  { key: "agentId",     label: "Agent" },
  { key: "spendMicros", label: "Spend" },
  { key: "capMicros",   label: "Cap" },
  { key: "_pct",         label: "% Used", width: "120px" },
  { key: "_actions",     label: "",       width: "90px" },
];
</script>

<template>
  <PageShell title="Spend Caps" icon="i-lucide-gauge">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <ErrorBanner v-if="loadError" :message="loadError" />
      <!-- Org section -->
      <section class="flex flex-col gap-3">
        <h3 class="text-sm font-semibold text-highlighted">Organization</h3>
        <div class="flex flex-wrap items-center gap-6">
          <div class="flex flex-col">
            <span class="text-muted text-xs">Current-period spend</span>
            <span class="font-mono text-xs break-all">{{ fmtAmount(summary.orgSpendMicros) }}</span>
          </div>
          <div class="flex flex-col">
            <span class="text-muted text-xs">Cap</span>
            <span class="font-mono text-xs break-all">{{
              summary.orgCapMicros ? fmtAmount(summary.orgCapMicros) : "no cap set"
            }}</span>
          </div>
          <div class="min-w-32 flex-1 sm:max-w-xs" data-testid="org-utilization">
            <UProgress
              v-if="summary.orgCapMicros"
              :model-value="Math.min(100, pctUsed(summary.orgSpendMicros, summary.orgCapMicros))"
              :color="pctUsed(summary.orgSpendMicros, summary.orgCapMicros) >= 90 ? 'error' : 'primary'"
              aria-label="Organization cap used"
            />
          </div>
          <span class="text-muted text-xs" data-testid="org-pct">
            {{ summary.orgCapMicros ? `${pctUsed(summary.orgSpendMicros, summary.orgCapMicros)}%` : "—" }}
          </span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <UInput
            v-model="orgCapInput"
            type="number"
            step="0.01"
            min="0"
            placeholder="org cap amount"
            class="w-full sm:w-44"
            data-testid="org-cap-input"
          />
          <UButton icon="i-lucide-plus" data-testid="org-cap-save-btn" @click="saveOrgCap">
            Set org cap
          </UButton>
          <UButton
            color="error"
            variant="soft"
            size="sm"
            icon="i-lucide-trash-2"
            v-if="summary.orgCapMicros"
            data-testid="org-cap-clear-btn"
            @click="clearOrgCap"
          >
            Clear
          </UButton>
        </div>
      </section>
      <!-- Per-user section -->
      <section class="flex flex-col gap-3">
        <h3 class="text-sm font-semibold text-highlighted">Per-user</h3>
        <div class="flex flex-wrap items-center gap-2">
          <UInput
            v-model="userSubject"
            list="spend-caps-members"
            placeholder="user (pick or type email)"
            class="w-full sm:w-64"
            data-testid="user-pick"
          />
          <datalist id="spend-caps-members">
            <option v-for="m in members" :key="m.subject" :value="m.subject">
              {{ m.name || m.email || m.subject }}
            </option>
          </datalist>
          <UInput
            v-model="userCapInput"
            type="number"
            step="0.01"
            min="0"
            placeholder="cap amount"
            class="w-full sm:w-44"
            data-testid="user-cap-input"
          />
          <UButton icon="i-lucide-plus" data-testid="user-cap-save-btn" @click="saveUserCap">
            Set cap
          </UButton>
        </div>
        <DataTable
          :columns="USER_COLS"
          :rows="summary.users"
          :loading="loading"
          empty-text="No per-user spend recorded this period."
          :row-attrs="{ 'data-testid': 'user-row' }"
        >
          <template #userId="{ row }">
            <div class="font-mono text-xs wrap-break-word">{{ row.userId }}</div>
          </template>
          <template #spendMicros="{ row }">
            <div class="font-mono text-xs wrap-break-word">{{ fmtAmount(row.spendMicros) }}</div>
          </template>
          <template #capMicros="{ row }">
            <div class="font-mono text-xs wrap-break-word">
              {{ row.capMicros ? fmtAmount(row.capMicros) : "—" }}
            </div>
          </template>
          <template #_pct="{ row }">
            {{ row.capMicros ? `${pctUsed(row.spendMicros, row.capMicros)}%` : "—" }}
          </template>
          <template #_actions="{ row }">
            <div class="flex justify-end">
              <UButton
                color="error"
                variant="soft"
                size="sm"
                icon="i-lucide-trash-2"
                v-if="capId('user', row.userId)"
                :data-testid="`delete-user-${row.userId}`"
                @click="removeUserCap(row)"
              >
                Delete
              </UButton>
            </div>
          </template>
        </DataTable>
      </section>
      <!-- Per-agent section -->
      <section class="flex flex-col gap-3">
        <h3 class="text-sm font-semibold text-highlighted">Per-agent</h3>
        <div class="flex flex-wrap items-center gap-2">
          <UInput
            v-model="agentId"
            list="spend-caps-agents"
            placeholder="agent (pick or type id)"
            class="w-full sm:w-64"
            data-testid="agent-pick"
          />
          <datalist id="spend-caps-agents">
            <option v-for="a in agents" :key="a.id" :value="a.id">{{ a.name || a.id }}</option>
          </datalist>
          <UInput
            v-model="agentCapInput"
            type="number"
            step="0.01"
            min="0"
            placeholder="cap amount"
            class="w-full sm:w-44"
            data-testid="agent-cap-input"
          />
          <UButton icon="i-lucide-plus" data-testid="agent-cap-save-btn" @click="saveAgentCap">
            Set cap
          </UButton>
        </div>
        <DataTable
          :columns="AGENT_COLS"
          :rows="summary.agents"
          :loading="loading"
          empty-text="No per-agent spend recorded this period."
          :row-attrs="{ 'data-testid': 'agent-row' }"
        >
          <template #agentId="{ row }">
            <div class="font-mono text-xs wrap-break-word">{{ row.agentId }}</div>
          </template>
          <template #spendMicros="{ row }">
            <div class="font-mono text-xs wrap-break-word">{{ fmtAmount(row.spendMicros) }}</div>
          </template>
          <template #capMicros="{ row }">
            <div class="font-mono text-xs wrap-break-word">
              {{ row.capMicros ? fmtAmount(row.capMicros) : "—" }}
            </div>
          </template>
          <template #_pct="{ row }">
            {{ row.capMicros ? `${pctUsed(row.spendMicros, row.capMicros)}%` : "—" }}
          </template>
          <template #_actions="{ row }">
            <div class="flex justify-end">
              <UButton
                color="error"
                variant="soft"
                size="sm"
                icon="i-lucide-trash-2"
                v-if="capId('agent', row.agentId)"
                :data-testid="`delete-agent-${row.agentId}`"
                @click="removeAgentCap(row)"
              >
                Delete
              </UButton>
            </div>
          </template>
        </DataTable>
      </section>
    </template>
  </PageShell>
</template>
