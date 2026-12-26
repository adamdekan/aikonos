<script setup>
import DataTable from "../../components/ui/DataTable.vue";
import FormField from "../../components/ui/FormField.vue";
// Directory sync (AG-16): provisioning.mode, the SCIM tenant URL and the
// tenant's SCIM bearer tokens. A new token is shown once, then only its prefix.
import SelectField from "../../components/ui/SelectField.vue";
import { ref, computed, onMounted } from "vue";
import { getScim, createScimToken, revokeScimToken, setProvisioningMode } from "../../api/admin.js";
import { useToast } from "../../components/ui/useToast.js";

const emit = defineEmits(["mode"]);
const { push: toast } = useToast();

const mode      = ref("jit");
const baseUrl   = ref("");
const tokens    = ref([]);
const rawToken  = ref("");   // shown once after create/rotate; cleared on dismiss
const error     = ref("");
const busy      = ref(false);
const forbidden = ref(false);

// No configured external base URL: guess the external surface on this host.
const scimUrl = computed(() => baseUrl.value || `${location.protocol}//${location.hostname}:8090/scim/v2`);

async function load() {
  error.value = "";
  try {
    const data = await getScim();
    if (data.forbidden) { forbidden.value = true; return; }
    mode.value    = data.mode || "jit";
    baseUrl.value = data.baseUrl || "";
    tokens.value  = data.tokens ?? [];
    emit("mode", mode.value);
  } catch (e) {
    error.value = e.message;
  }
}

onMounted(load);

async function changeMode(next) {
  if (next === mode.value) return;
  const msg = next === "scim"
    ? "Switch to SCIM? Email rules stop granting groups; the identity provider decides membership and deactivation."
    : "Switch back to email rules? The SCIM endpoint stops serving and email rules grant groups again.";
  if (!confirm(msg)) return;
  busy.value = true;
  error.value = "";
  try {
    const resp = await setProvisioningMode(next);
    if (resp?.forbidden) { error.value = resp.error || "You are not a tenant admin."; return; }
    mode.value = next;
    emit("mode", next);
    toast("ok", `Provisioning mode: ${next}.`);
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}

async function mint(replacesId = "") {
  if (replacesId && !confirm("Rotate this token? The old token stops working now; paste the new one into the identity provider.")) return;
  busy.value = true;
  error.value = "";
  try {
    const resp = await createScimToken(replacesId);
    if (resp.forbidden || resp.error) { error.value = resp.error || "You are not a tenant admin."; return; }
    rawToken.value = resp.rawToken ?? "";
    await load();
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}

async function revoke(t) {
  if (!confirm(`Revoke token ${t.prefix}…? Provisioning with it stops at once.`)) return;
  busy.value = true;
  error.value = "";
  try {
    const resp = await revokeScimToken(t.id);
    if (resp?.forbidden) { error.value = resp.error || "You are not a tenant admin."; return; }
    toast("ok", "Token revoked.");
    await load();
  } catch (e) {
    error.value = e.message;
  } finally {
    busy.value = false;
  }
}

function copy(text) {
  navigator.clipboard?.writeText(text).then(() => toast("ok", "Copied."));
}

function fmt(iso) {
  return iso ? new Date(iso).toLocaleString() : "never";
}

const MODE_ITEMS = [
  { label: "Email rules at first sign-in (jit)", value: "jit" },
  { label: "Identity provider via SCIM (scim)", value: "scim" },
];
const TOKEN_COLS = [
  { key: "prefix", label: "Token" },
  { key: "createdAt", label: "Created" },
  { key: "lastUsedAt", label: "Last used" },
  { key: "expiresAt", label: "Expires" },
  { key: "_actions", label: "" },
];
</script>

<template>
  <section
    v-if="!forbidden"
    class="flex flex-col gap-3 p-4 rounded-lg border border-default bg-(--bg-elevated)"
    data-testid="scim-section"
  >
    <h3 class="text-sm font-semibold text-highlighted">Directory sync (SCIM)</h3>
    <p class="max-w-prose text-sm text-muted">
      With SCIM the identity provider (Entra ID) creates users, deactivates leavers (a block) and sets group
      membership. Email rules below stop granting groups.
    </p>
    <UAlert
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      v-if="error"
      data-testid="scim-error"
    >
      <template #description>{{ error }}</template>
    </UAlert>
    <FormField label="Provisioning mode">
      <SelectField
        data-testid="scim-mode-select"
        :model-value="mode"
        :disabled="busy"
        :items="MODE_ITEMS"
        class="w-full sm:w-96"
        @update:model-value="changeMode($event)"
      />
    </FormField>
    <FormField label="SCIM tenant URL">
      <div class="flex gap-2 sm:max-w-xl">
        <UInput data-testid="scim-base-url" class="w-full" :model-value="scimUrl" readonly />
        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-copy"
          data-testid="scim-copy-url"
          label="Copy"
          @click="copy(scimUrl)"
        />
      </div>
    </FormField>
    <UAlert
      color="success"
      variant="subtle"
      icon="i-lucide-circle-check"
      v-if="rawToken"
      data-testid="scim-raw-token-panel"
    >
      <template #description>
        <div>Copy this token into the identity provider now. It is not shown again.</div>
        <code data-testid="scim-raw-token" class="font-mono text-xs break-all">{{ rawToken }}</code>
        <div class="flex flex-wrap items-center justify-end gap-2">
          <UButton color="neutral" variant="ghost" data-testid="scim-copy-token" @click="copy(rawToken)">
            Copy
          </UButton>
          <UButton color="neutral" variant="ghost" data-testid="scim-raw-dismiss" @click="rawToken = ''">
            Done
          </UButton>
        </div>
      </template>
    </UAlert>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-sm font-medium">Secret tokens</span>
      <UButton data-testid="scim-create-token" :disabled="busy" @click="mint()">Create token</UButton>
    </div>
    <p v-if="!tokens.length" class="text-muted" data-testid="scim-no-tokens">No active SCIM tokens.</p>
    <DataTable
      v-else
      :columns="TOKEN_COLS"
      :rows="tokens"
      :row-attrs="{ 'data-testid': 'scim-token-row' }"
    >
      <template #prefix="{ row }">
        <span class="font-mono text-xs">{{ row.prefix }}…</span>
      </template>
      <template #createdAt="{ row }">
        <span class="text-muted">{{ fmt(row.createdAt) }} · {{ row.createdBy }}</span>
      </template>
      <template #lastUsedAt="{ row }">
        <span class="text-muted">{{ fmt(row.lastUsedAt) }}</span>
      </template>
      <template #expiresAt="{ row }">
        <span class="text-muted" data-testid="scim-token-expires">{{ fmt(row.expiresAt) }}</span>
      </template>
      <template #_actions="{ row }">
        <div class="flex justify-end gap-2">
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            :data-testid="`scim-rotate-${row.id}`"
            :disabled="busy"
            label="Rotate"
            @click="mint(row.id)"
          />
          <UButton
            color="error"
            variant="soft"
            size="sm"
            :data-testid="`scim-revoke-${row.id}`"
            :disabled="busy"
            label="Revoke"
            @click="revoke(row)"
          />
        </div>
      </template>
    </DataTable>
  </section>
</template>
