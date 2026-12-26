<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref, onMounted } from "vue";
import { listNetworkRules, addNetworkRule, deleteNetworkRule } from "../../api/admin.js";
import DataTable from "../../components/ui/DataTable.vue";
import FormField from "../../components/ui/FormField.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const rules     = ref([]);
const forbidden = ref(false);
const loading   = ref(false);
const error     = ref("");

// form state (inline add-rule form — not a modal, keep the UX identical)
const scopeKind    = ref("TENANT");
const scopeValue   = ref("");
const action       = ref("ALLOW");
const hostPattern  = ref("");
const note         = ref("");

async function load() {
  loading.value   = true;
  error.value     = "";
  forbidden.value = false;
  try {
    const data = await listNetworkRules();
    if (data.forbidden) { forbidden.value = true; return; }
    rules.value = data.rules ?? [];
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function submit() {
  if (!hostPattern.value.trim()) {
    error.value = "host pattern is required";
    return;
  }
  error.value = "";
  try {
    const resp = await addNetworkRule({
      scopeKind:   scopeKind.value,
      scopeValue:  scopeKind.value === "TENANT" ? "" : scopeValue.value.trim(),
      action:      action.value,
      hostPattern: hostPattern.value.trim(),
      note:        note.value.trim(),
    });
    if (resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    hostPattern.value = "";
    note.value        = "";
    scopeValue.value  = "";
    toast("ok", "Rule added.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

async function remove(rule) {
  error.value = "";
  try {
    const resp = await deleteNetworkRule(rule.id);
    if (resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    toast("ok", "Rule deleted.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

function actionColor(a) {
  return { ALLOW: "success", DENY: "error", ASK: "warning" }[a] ?? "neutral";
}

function scopeLabel(r) {
  if (r.scopeKind === "TENANT") return "tenant";
  return `${r.scopeKind.toLowerCase()}:${r.scopeValue}`;
}

const TABLE_COLS = [
  { key: "scope",        label: "Scope" },
  { key: "action",       label: "Action",  width: "90px" },
  { key: "hostPattern",  label: "Host" },
  { key: "note",         label: "Note" },
  { key: "_actions",     label: "",        width: "90px" },
];
</script>

<template>
  <PageShell title="Network Access" icon="i-lucide-globe">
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
      <!-- Add rule form -->
      <div class="flex flex-wrap items-center gap-2">
        <SelectField
          v-model="scopeKind"
          data-testid="rule-scope-kind"
          :items="[
            { label: 'Tenant', value: 'TENANT' },
            { label: 'Group', value: 'GROUP' },
            { label: 'User', value: 'USER' },
          ]"
          class="w-full sm:w-56"
        />
        <UInput
          v-if="scopeKind !== 'TENANT'"
          v-model="scopeValue"
          :placeholder="scopeKind === 'GROUP' ? 'group name' : 'user email'"
          class="w-full sm:w-48"
        />
        <SelectField
          v-model="action"
          data-testid="rule-action"
          :items="[
            { label: 'ALLOW', value: 'ALLOW' },
            { label: 'DENY', value: 'DENY' },
            { label: 'ASK', value: 'ASK' },
          ]"
          class="w-full sm:w-56"
        />
        <UInput
          v-model="hostPattern"
          placeholder="host or *.suffix or *"
          class="w-full sm:w-64"
          data-testid="rule-host"
        />
        <UInput v-model="note" placeholder="note (optional)" class="w-full sm:w-48" />
        <UButton icon="i-lucide-plus" data-testid="add-rule-btn" @click="submit">Add rule</UButton>
      </div>
      <DataTable
        :columns="TABLE_COLS"
        :rows="rules"
        :loading="loading"
        empty-text="No rules — the tenant default is ALLOW (all hosts reachable). Add a TENANT * DENY catch-all plus ALLOW entries to build an allow-list."
        :row-attrs="{ 'data-testid': 'rule-row' }"
      >
        <template #scope="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ scopeLabel(row) }}</div>
        </template>
        <template #action="{ row }">
          <UBadge :color="actionColor(row.action)">{{ row.action }}</UBadge>
        </template>
        <template #hostPattern="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ row.hostPattern }}</div>
        </template>
        <template #note="{ row }">
          <div class="text-muted">{{ row.note }}</div>
        </template>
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
