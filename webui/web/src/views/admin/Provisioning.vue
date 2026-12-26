<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import { listProvisioningRules, addProvisioningRule, deleteProvisioningRule } from "../../api/admin.js";
import DataTable from "../../components/ui/DataTable.vue";
import FormField from "../../components/ui/FormField.vue";
import { useToast } from "../../components/ui/useToast.js";
import ScimSettings from "./ScimSettings.vue";

const { push: toast } = useToast();

const rules     = ref([]);
const forbidden = ref(false);
const loading   = ref(false);
const error     = ref("");
const addNotice = ref("");
const mode      = ref("jit"); // provisioning.mode, reported by ScimSettings (AG-16)

// form state
const matcher    = ref("");
const groupsRaw  = ref("");

async function load() {
  loading.value   = true;
  error.value     = "";
  forbidden.value = false;
  try {
    const data = await listProvisioningRules();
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
  if (!matcher.value.trim()) {
    error.value = "matcher is required";
    return;
  }
  const groups = groupsRaw.value
    .split(",")
    .map((g) => g.trim())
    .filter(Boolean);
  if (groups.length === 0) {
    error.value = "at least one group is required";
    return;
  }
  error.value  = "";
  addNotice.value = "";
  try {
    const resp = await addProvisioningRule(matcher.value.trim(), groups);
    if (resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    if (resp.error) {
      error.value = resp.error;
      return;
    }
    const count = resp.appliedCount ?? 0;
    matcher.value   = "";
    groupsRaw.value = "";
    toast("ok", "Rule added.");
    if (count > 0) {
      addNotice.value = `Applied to ${count} existing user${count === 1 ? "" : "s"}.`;
    }
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

async function remove(rule) {
  if (!confirm(`Delete rule for "${rule.matcher}"? Granted roles are not revoked.`)) return;
  error.value = "";
  try {
    const resp = await deleteProvisioningRule(rule.id);
    if (resp && resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    toast("ok", "Rule deleted.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

function formatGroups(groups) {
  return groups ?? [];
}

function formatDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}

const TABLE_COLS = [
  { key: "matcher",   label: "Matcher" },
  { key: "groups",    label: "Groups" },
  { key: "createdBy", label: "Created by", width: "160px" },
  { key: "createdAt", label: "Created at", width: "160px" },
  { key: "_actions",  label: "",           width: "90px" },
];
</script>

<template>
  <PageShell title="Provisioning" icon="i-lucide-shield-user">
    <ScimSettings @mode="mode = $event" />
    <h2 class="text-base font-semibold">Email rules</h2>
    <UAlert
      color="info"
      variant="subtle"
      icon="i-lucide-info"
      v-if="mode === 'scim'"
      data-testid="rules-off-notice"
    >
      <template #description>
        Provisioning mode is <code>scim</code>: email rules grant nothing and new rules are refused. Group
        membership comes from the identity provider.
      </template>
    </UAlert>
    <!-- semantic banner explaining rule behaviour -->
    <UAlert color="info" variant="subtle" icon="i-lucide-info" v-else>
      <template #description>
        Wildcard rules (<code>*@domain</code>) apply once at a user's first login. Exact-email rules also
        apply immediately to users who have already signed in. Deleting a rule does
        <strong>not</strong> revoke granted roles — use the Roles tab.
      </template>
    </UAlert>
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
      <UAlert
        color="success"
        variant="subtle"
        icon="i-lucide-circle-check"
        v-if="addNotice"
        data-testid="add-notice"
      >
        <template #description>{{ addNotice }}</template>
      </UAlert>
      <!-- Add rule form -->
      <div class="flex flex-wrap items-center gap-2">
        <UInput
          v-model="matcher"
          placeholder="alice@example.com or *@example.com"
          class="w-full sm:w-64"
          data-testid="rule-matcher"
        />
        <UInput
          v-model="groupsRaw"
          placeholder="group1, group2"
          class="w-full sm:w-64"
          data-testid="rule-groups"
        />
        <UButton
          icon="i-lucide-plus"
          data-testid="add-rule-btn"
          :disabled="mode === 'scim'"
          @click="submit"
        >
          Add rule
        </UButton>
      </div>
      <DataTable
        :columns="TABLE_COLS"
        :rows="rules"
        :loading="loading"
        empty-text="No provisioning rules. Add a wildcard rule (*@yourdomain.com) to auto-grant groups on first login."
        :row-attrs="{ 'data-testid': 'rule-row' }"
      >
        <template #matcher="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ row.matcher }}</div>
        </template>
        <template #groups="{ row }">
          <UBadge v-for="g in formatGroups(row.groups)" :key="g">{{ g }}</UBadge>
          <span v-if="!row.groups || row.groups.length === 0" class="text-muted">—</span>
        </template>
        <template #createdBy="{ row }">
          <div class="text-muted">{{ row.createdBy || "—" }}</div>
        </template>
        <template #createdAt="{ row }">
          <div class="text-muted">{{ formatDate(row.createdAt) }}</div>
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
