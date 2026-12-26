<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import { getOrgSettings, updateOrgSettings } from "../../api/admin.js";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

// The connector provider set is fixed in the broker (connector.Provider). Ids
// must match the broker's string values used by the A7 allowlist check.
const PROVIDERS = [
  { id: "google_drive", label: "Google Drive" },
  { id: "onedrive", label: "OneDrive" },
];

const forbidden = ref(false);
const loading = ref(false);
const error = ref("");
const saving = ref(false);

const enabled = ref(false);
const allowed = ref(new Set());
const updatedBy = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  forbidden.value = false;
  try {
    const data = await getOrgSettings();
    if (data.forbidden) { forbidden.value = true; return; }
    const s = data.settings ?? {};
    enabled.value = s.connectorAllowlistEnabled ?? false;
    allowed.value = new Set(s.connectorAllowlist ?? []);
    updatedBy.value = s.updatedBy ?? "";
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function persist() {
  saving.value = true;
  error.value = "";
  try {
    const resp = await updateOrgSettings({
      connectorAllowlistEnabled: enabled.value,
      connectorAllowlist: [...allowed.value],
    });
    if (resp.forbidden) { error.value = resp.error || "You are not a tenant admin."; await load(); return; }
    const s = resp.settings ?? {};
    enabled.value = s.connectorAllowlistEnabled ?? false;
    allowed.value = new Set(s.connectorAllowlist ?? []);
    updatedBy.value = s.updatedBy ?? updatedBy.value;
    toast("ok", "Connector allowlist saved.");
  } catch (e) {
    error.value = e.message;
    await load();
  } finally {
    saving.value = false;
  }
}

function toggleEnabled(next) {
  enabled.value = next;
  persist();
}

function toggleProvider(id) {
  if (allowed.value.has(id)) allowed.value.delete(id);
  else allowed.value.add(id);
  // reassign to trigger reactivity on the Set
  allowed.value = new Set(allowed.value);
  persist();
}
</script>

<template>
  <PageShell title="Connector Allowlist" icon="i-lucide-link">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <p class="max-w-prose text-sm text-muted">
        Control which third-party connectors members may link to their workspace. When the allowlist is off,
        any configured connector can be linked. When on, members can only begin OAuth for the providers you
        check below — every other
        <code>BeginConnectorAuth</code> is refused. MCP servers are separately admin-managed and are not
        affected by this list.
      </p>
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        v-if="error"
        data-testid="error-banner"
      >
        <template #description>{{ error }}</template>
      </UAlert>
      <div
        class="flex items-start justify-between gap-6 p-4 rounded-lg border border-default bg-(--bg-elevated)"
        data-testid="allowlist-enabled-row"
      >
        <div class="flex min-w-0 flex-col gap-1">
          <div class="text-sm font-medium text-highlighted">Restrict connectors to the allowlist</div>
          <p class="max-w-prose text-sm text-muted">
            When enabled, only the checked providers below may be linked.
          </p>
          <p v-if="updatedBy" class="text-xs text-dimmed">
            Last changed by <span class="font-mono text-xs break-all">{{ updatedBy }}</span>
          </p>
        </div>
        <USwitch
          :model-value="enabled"
          :disabled="saving || loading"
          aria-label="Restrict connectors to the allowlist"
          data-testid="allowlist-toggle"
          @update:model-value="toggleEnabled"
        />
      </div>
      <div
        v-if="enabled"
        class="flex flex-col gap-3 p-4 rounded-lg border border-default bg-(--bg-elevated)"
        data-testid="provider-list"
      >
        <div class="text-sm font-medium">Allowed providers</div>
        <div
          v-for="p in PROVIDERS"
          :key="p.id"
          class="flex items-center gap-3 text-sm"
          :data-testid="`provider-${p.id}`"
        >
          <USwitch
            :model-value="allowed.has(p.id)"
            :disabled="saving"
            :aria-label="p.label"
            @update:model-value="toggleProvider(p.id)"
          />
          <span>{{ p.label }}</span>
          <code class="text-xs text-muted">{{ p.id }}</code>
        </div>
        <p v-if="allowed.size === 0" class="text-sm text-warning">
          No providers checked — members cannot link any connector while the allowlist is on.
        </p>
      </div>
    </template>
  </PageShell>
</template>
