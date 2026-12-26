<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import {
  listRateLimitPolicies,
  setRateLimitPolicy,
  deleteRateLimitPolicy,
  listAgents,
  listLlmProviders,
} from "../../api/admin.js";
import SelectField from "../../components/ui/SelectField.vue";
import DataTable from "../../components/ui/DataTable.vue";
import FormField from "../../components/ui/FormField.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const policies  = ref([]);
const forbidden = ref(false);
const loading   = ref(false);
const error     = ref("");

// form state
const agentId  = ref("");
const provider = ref("");
const rpmLimit = ref("");
const tpmLimit = ref("");

async function load() {
  loading.value   = true;
  error.value     = "";
  forbidden.value = false;
  try {
    const data = await listRateLimitPolicies();
    if (data.forbidden) { forbidden.value = true; return; }
    policies.value = data.policies ?? [];
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

// The broker matches both by id, so they are picked, not typed.
const agentItems = ref([{ label: "All agents", value: "" }]);
const providerItems = ref([{ label: "All providers", value: "" }]);

async function loadChoices() {
  const add = (items, rows) => {
    items.value = [items.value[0], ...(rows ?? []).map((r) => ({ label: r.name || r.id, value: r.id }))];
  };
  try {
    const [agents, providers] = await Promise.all([listAgents(), listLlmProviders()]);
    add(agentItems, agents?.agents);
    add(providerItems, providers?.providers);
  } catch (e) {
    error.value = `Could not load agents and providers: ${e.message}`;
  }
}

onMounted(async () => {
  await load();
  if (!forbidden.value) await loadChoices();
});

async function submit() {
  error.value = "";
  // A number input yields a number, or "" when empty.
  const limit = (v) => (String(v).trim() === "" ? undefined : parseInt(v, 10));
  const rpm = limit(rpmLimit.value);
  const tpm = limit(tpmLimit.value);
  if (rpm !== undefined && (isNaN(rpm) || rpm < 0)) { error.value = "RPM must be a non-negative integer."; return; }
  if (tpm !== undefined && (isNaN(tpm) || tpm < 0)) { error.value = "TPM must be a non-negative integer."; return; }
  try {
    const resp = await setRateLimitPolicy({
      agentId:  agentId.value  || undefined,
      provider: provider.value || undefined,
      rpmLimit: rpm,
      tpmLimit: tpm,
    });
    if (resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    agentId.value  = "";
    provider.value = "";
    rpmLimit.value = "";
    tpmLimit.value = "";
    toast("ok", "Policy added.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

async function remove(policy) {
  error.value = "";
  try {
    const resp = await deleteRateLimitPolicy(policy.id);
    if (resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    toast("ok", "Policy deleted.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

function fmtLimit(val) {
  if (val === null || val === undefined) return "∞";
  if (val === -1) return "∞";
  if (val === 0) return "deny-all";
  return val;
}

const TABLE_COLS = [
  { key: "agentId",   label: "Agent ID" },
  { key: "provider",  label: "Provider" },
  { key: "rpmLimit",  label: "RPM Limit", width: "110px" },
  { key: "tpmLimit",  label: "TPM Limit", width: "110px" },
  { key: "_actions",  label: "",          width: "90px" },
];
</script>

<template>
  <PageShell title="Rate Limits" icon="i-lucide-gauge">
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
      <!-- Add policy form -->
      <div class="flex flex-wrap items-center gap-2">
        <SelectField
          v-model="agentId"
          :items="agentItems"
          searchable
          aria-label="Agent"
          class="w-full sm:w-64"
          data-testid="policy-agent-id"
        />
        <SelectField
          v-model="provider"
          :items="providerItems"
          aria-label="Provider"
          class="w-full sm:w-64"
          data-testid="policy-provider"
        />
        <UInput
          v-model="rpmLimit"
          type="number"
          min="0"
          placeholder="RPM, blank = unlimited"
          aria-label="Requests per minute"
          class="w-full sm:w-56"
          data-testid="policy-rpm-limit"
        />
        <UInput
          v-model="tpmLimit"
          type="number"
          min="0"
          placeholder="TPM, blank = unlimited"
          aria-label="Tokens per minute"
          class="w-full sm:w-56"
          data-testid="policy-tpm-limit"
        />
        <UButton icon="i-lucide-plus" data-testid="add-policy-btn" @click="submit">Add Policy</UButton>
      </div>
      <DataTable
        :columns="TABLE_COLS"
        :rows="policies"
        :loading="loading"
        empty-text="No rate limit policies — all agents and providers are unrestricted."
        :row-attrs="{ 'data-testid': 'policy-row' }"
      >
        <template #agentId="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ row.agentId ?? "—" }}</div>
        </template>
        <template #provider="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ row.provider ?? "—" }}</div>
        </template>
        <template #rpmLimit="{ row }">{{ fmtLimit(row.rpmLimit) }}</template>
        <template #tpmLimit="{ row }">{{ fmtLimit(row.tpmLimit) }}</template>
        <template #_actions="{ row }">
          <div class="flex justify-end">
            <UButton
              color="error"
              variant="soft"
              size="sm"
              icon="i-lucide-trash-2"
              :data-testid="`delete-${row.id}`"
              @click="remove(row)"
            >
              Delete
            </UButton>
          </div>
        </template>
      </DataTable>
    </template>
  </PageShell>
</template>
