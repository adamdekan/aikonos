<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref, onMounted } from "vue";
import {
  getWebSearchConfig,
  upsertWebSearchConfig,
  deleteWebSearchConfig,
  testWebSearchConfig,
} from "../../api/admin.js";
import FormField from "../../components/ui/FormField.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const forbidden = ref(false);
const loading   = ref(false);
const error     = ref("");
const saving    = ref(false);
const deleting  = ref(false);

const hasKey    = ref(false);
const updatedBy = ref("");
const updatedAt = ref("");

const fEngine     = ref("brave");
const fMaxResults = ref(10);
const fApiKey     = ref("");
const formError   = ref("");

// Test-probe state. testResult: null = untested, else { ok, message }.
const testing    = ref(false);
const testResult = ref(null);

// applyConfig populates the form from a {config} response (or resets it to the
// empty/unconfigured state on delete). The key field is never pre-filled —
// hasKey drives the placeholder instead (write-only contract).
function applyConfig(c) {
  hasKey.value      = c?.hasKey ?? false;
  updatedBy.value   = c?.updatedBy ?? "";
  updatedAt.value   = c?.updatedAt ?? "";
  fEngine.value     = c?.engine || "brave";
  fMaxResults.value = c?.maxResults || 10;
  fApiKey.value     = "";
}

async function load() {
  loading.value   = true;
  error.value     = "";
  forbidden.value = false;
  try {
    const data = await getWebSearchConfig();
    if (data.forbidden) { forbidden.value = true; return; }
    applyConfig(data.config);
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

// validateForm returns an error string, or "" when the form is valid.
function validateForm() {
  if (!fEngine.value) return "Engine is required.";
  if (!Number.isInteger(fMaxResults.value) || fMaxResults.value < 1) {
    return "Max results must be a positive integer.";
  }
  return "";
}

// buildPayload assembles the wire payload. apiKey sent "" when left blank —
// the broker preserves the stored key on an edit (same contract as the M365
// client secret / LLM provider API key).
function buildPayload() {
  return {
    engine: fEngine.value,
    maxResults: fMaxResults.value,
    apiKey: fApiKey.value,
  };
}

async function submit() {
  formError.value = "";
  testResult.value = null;
  const err = validateForm();
  if (err) { formError.value = err; return; }

  saving.value = true;
  try {
    const resp = await upsertWebSearchConfig(buildPayload());
    if (resp.forbidden) { formError.value = resp.error || "You are not a tenant admin."; return; }
    applyConfig(resp.config);
    toast("ok", "Web search config saved.");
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
    const res = await testWebSearchConfig(buildPayload());
    if (res.forbidden) { formError.value = res.error || "You are not a tenant admin."; return; }
    testResult.value = { ok: res.ok, message: res.detail || (res.ok ? "Search probe succeeded." : "Search probe failed.") };
  } catch (e) {
    testResult.value = { ok: false, message: e.message };
  } finally {
    testing.value = false;
  }
}

async function removeConfig() {
  if (!confirm("Delete the web search configuration? Agents will no longer be able to use web.search until this is reconfigured.")) return;
  error.value = "";
  deleting.value = true;
  try {
    await deleteWebSearchConfig();
    applyConfig(null);
    testResult.value = null;
    toast("ok", "Web search config deleted.");
  } catch (e) {
    error.value = e.message;
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <PageShell title="Web Search" icon="i-lucide-search">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <p class="max-w-prose text-sm text-muted">
        Configures the org-wide search engine backing the <code>web.search</code> tool. Agents query this
        engine to discover URLs, then load results with <code>web.fetch</code>.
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
      <div class="flex max-w-xl flex-col gap-4 p-4 rounded-lg border border-default bg-(--bg-elevated)">
        <FormField label="Engine" required>
          <SelectField
            v-model="fEngine"
            data-testid="websearch-engine"
            :disabled="loading"
            :items="[
              { label: 'Brave', value: 'brave' },
              { label: 'Exa', value: 'exa' },
              { label: 'Tavily', value: 'tavily' },
            ]"
            class="w-full sm:w-56"
          />
        </FormField>
        <FormField label="Max results" required>
          <UInput
            v-model.number="fMaxResults"
            type="number"
            min="1"
            data-testid="websearch-max-results"
            :disabled="loading"
          />
        </FormField>
        <FormField label="API key">
          <UInput
            v-model="fApiKey"
            type="password"
            :placeholder="hasKey ? '•••••• (unchanged)' : 'Enter API key'"
            data-testid="websearch-api-key"
            autocomplete="new-password"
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
          data-testid="websearch-test-result"
          :description="testResult.message"
        />
        <div class="flex flex-wrap items-center justify-end gap-2">
          <UButton
            color="neutral"
            variant="outline"
            type="button"
            data-testid="websearch-test-btn"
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
            data-testid="websearch-delete-btn"
            :disabled="deleting || loading"
            @click="removeConfig"
          >
            Delete
          </UButton>
          <UButton
            type="button"
            data-testid="websearch-save-btn"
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
