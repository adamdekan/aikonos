<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import {
  getM365Connection,
  upsertM365Connection,
  deleteM365Connection,
  testM365Connection,
} from "../../api/admin.js";
import FormField from "../../components/ui/FormField.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const forbidden = ref(false);
const loading   = ref(false);
const error     = ref("");
const saving    = ref(false);
const deleting  = ref(false);

const hasSecret = ref(false);
const updatedBy = ref("");
const updatedAt = ref("");

const fTenantId = ref("");
const fClientId = ref("");
const fSecret   = ref("");
const fEnabled  = ref(false);
const formError = ref("");

// Test-connection state. testResult: null = untested, else { ok, message }.
const testing    = ref(false);
const testResult = ref(null);

// applyConnection populates the form from a {connection} response (or resets
// it to the empty/unconfigured state on delete). The secret field is never
// pre-filled — hasSecret drives the placeholder instead (write-only contract).
function applyConnection(c) {
  hasSecret.value = c?.hasSecret ?? false;
  updatedBy.value = c?.updatedBy ?? "";
  updatedAt.value = c?.updatedAt ?? "";
  fTenantId.value = c?.entraTenantId ?? "";
  fClientId.value = c?.clientId ?? "";
  fEnabled.value  = c?.enabled ?? false;
  fSecret.value   = "";
}

async function load() {
  loading.value   = true;
  error.value     = "";
  forbidden.value = false;
  try {
    const data = await getM365Connection();
    if (data.forbidden) { forbidden.value = true; return; }
    applyConnection(data.connection);
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

// validateForm returns an error string, or "" when the form is valid.
function validateForm() {
  if (!fTenantId.value.trim()) return "Entra tenant ID is required.";
  if (!fClientId.value.trim()) return "Application (client) ID is required.";
  return "";
}

// buildPayload assembles the wire payload. clientSecret sent "" when left
// blank — the broker preserves the stored secret on an edit (same contract
// as the LLM provider API key).
function buildPayload() {
  return {
    entraTenantId: fTenantId.value.trim(),
    clientId: fClientId.value.trim(),
    clientSecret: fSecret.value,
    enabled: fEnabled.value,
  };
}

async function submit() {
  formError.value = "";
  testResult.value = null;
  const err = validateForm();
  if (err) { formError.value = err; return; }

  saving.value = true;
  try {
    const resp = await upsertM365Connection(buildPayload());
    if (resp.forbidden) { formError.value = resp.error || "You are not a tenant admin."; return; }
    applyConnection(resp.connection);
    toast("ok", "M365 connection saved.");
  } catch (e) {
    formError.value = e.message;
  } finally {
    saving.value = false;
  }
}

async function testConnection() {
  formError.value = "";
  testResult.value = null;
  const err = validateForm();
  if (err) { formError.value = err; return; }

  testing.value = true;
  try {
    const res = await testM365Connection(buildPayload());
    if (res.forbidden) { formError.value = res.error || "You are not a tenant admin."; return; }
    testResult.value = { ok: res.ok, message: res.detail || (res.ok ? "OBO exchange succeeded." : "Connection failed.") };
  } catch (e) {
    testResult.value = { ok: false, message: e.message };
  } finally {
    testing.value = false;
  }
}

async function disconnect() {
  if (!confirm("Disconnect Microsoft 365? Every user's OneDrive working-folder access stops until this is reconfigured.")) return;
  error.value = "";
  deleting.value = true;
  try {
    await deleteM365Connection();
    applyConnection(null);
    testResult.value = null;
    toast("ok", "M365 connection removed.");
  } catch (e) {
    error.value = e.message;
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <PageShell title="Microsoft 365" icon="i-lucide-hard-drive">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <p class="max-w-prose text-sm text-muted">
        Connects this tenant to your Azure AD org so every user's OneDrive is reachable through on-behalf-of
        (OBO) delegated access — no per-user connect step.
      </p>
      <div
        class="flex max-w-prose flex-col gap-2 rounded-lg border border-default p-4 text-sm text-muted"
        data-testid="m365-help"
      >
        <p>
          Use the <strong>same Entra app registration</strong> your users sign in with. Extend it with
          delegated Microsoft Graph permissions <code>Files.ReadWrite</code> and <code>offline_access</code>,
          add a client secret, then have a <strong>tenant admin grant admin consent</strong> in the Entra
          portal — this app cannot request consent on its own.
        </p>
        <p>
          <strong>Test connection</strong> runs a real OBO exchange with your own sign-in and reports exactly
          what's missing: <code>AADSTS65001</code> means admin consent hasn't been granted,
          <code>AADSTS7000215</code> means the client secret is wrong or expired, and
          <code>AADSTS500011</code> means this app registration doesn't match your tenant.
        </p>
      </div>
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        v-if="error"
        data-testid="error-banner"
      >
        <template #description>{{ error }}</template>
      </UAlert>
      <div class="flex max-w-xl flex-col gap-4 p-4 rounded-lg border border-default bg-(--bg-elevated)">
        <FormField label="Entra tenant ID" required>
          <UInput
            v-model="fTenantId"
            placeholder="00000000-0000-0000-0000-000000000000"
            data-testid="m365-tenant-id"
            :disabled="loading"
          />
        </FormField>
        <FormField label="Application (client) ID" required>
          <UInput
            v-model="fClientId"
            placeholder="00000000-0000-0000-0000-000000000000"
            data-testid="m365-client-id"
            :disabled="loading"
          />
        </FormField>
        <FormField label="Client secret">
          <UInput
            v-model="fSecret"
            type="password"
            :placeholder="hasSecret ? '•••••• (unchanged)' : 'Enter client secret'"
            data-testid="m365-secret"
            autocomplete="new-password"
            :disabled="loading"
          />
        </FormField>
        <FormField label="Enabled">
          <USwitch
            label="Enabled"
            v-model="fEnabled"
            data-testid="m365-enabled"
            aria-label="Enabled"
            :disabled="loading"
          />
        </FormField>
        <p v-if="updatedBy" class="text-xs text-dimmed">
          Last changed by <span class="font-mono text-xs break-all">{{ updatedBy }}</span>
          <span v-if="updatedAt"> on {{ updatedAt }}</span>
        </p>
        <div v-if="formError" class="text-sm text-error">{{ formError }}</div>
        <UAlert
          v-if="testResult"
          :color="testResult.ok ? 'success' : 'error'"
          variant="subtle"
          :icon="testResult.ok ? 'i-lucide-circle-check' : 'i-lucide-circle-alert'"
          data-testid="m365-test-result"
          :description="testResult.message"
        />
        <div class="flex flex-wrap items-center justify-end gap-2">
          <UButton
            color="neutral"
            variant="outline"
            type="button"
            data-testid="m365-test-btn"
            :disabled="testing || loading"
            @click="testConnection"
          >
            {{ testing ? "Testing…" : "Test connection" }}
          </UButton>
          <UButton
            color="error"
            variant="soft"
            size="sm"
            type="button"
            data-testid="m365-disconnect-btn"
            :disabled="deleting || loading"
            @click="disconnect"
          >
            Disconnect
          </UButton>
          <UButton
            type="button"
            data-testid="m365-save-btn"
            :disabled="saving || loading"
            @click="submit"
          >
            {{ saving ? "Saving…" : "Save" }}
          </UButton>
        </div>
      </div>
    </template>
  </PageShell>
</template>
