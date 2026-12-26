<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, computed, onMounted } from "vue";
import { getOrgSettings, updateOrgSettings } from "../../api/admin.js";
import ByteCounter from "./ByteCounter.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const MAX_CHARS = 4000;

const forbidden = ref(false);
const loading = ref(false);
const saving = ref(false);
const error = ref("");

const preamble = ref("");
const savedPreamble = ref("");
const updatedBy = ref("");
const updatedAt = ref("");

const dirty = computed(() => preamble.value !== savedPreamble.value);
const overLimit = computed(() => preamble.value.length > MAX_CHARS);

async function load() {
  loading.value = true;
  error.value = "";
  forbidden.value = false;
  try {
    const data = await getOrgSettings();
    if (data.forbidden) { forbidden.value = true; return; }
    const s = data.settings ?? {};
    preamble.value = s.instructionPreamble ?? "";
    savedPreamble.value = preamble.value;
    updatedBy.value = s.updatedBy ?? "";
    updatedAt.value = s.updatedAt ?? "";
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function save() {
  if (overLimit.value) { error.value = `Instructions exceed the ${MAX_CHARS}-character limit.`; return; }
  error.value = "";
  saving.value = true;
  try {
    const resp = await updateOrgSettings({ instructionPreamble: preamble.value });
    if (resp.forbidden) { error.value = resp.error || "You are not a tenant admin."; return; }
    const s = resp.settings ?? {};
    savedPreamble.value = s.instructionPreamble ?? preamble.value;
    updatedBy.value = s.updatedBy ?? "";
    updatedAt.value = s.updatedAt ?? "";
    toast("ok", "Organization instructions saved.");
  } catch (e) {
    error.value = e.message;
  } finally {
    saving.value = false;
  }
}

function revert() {
  preamble.value = savedPreamble.value;
  error.value = "";
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? iso : d.toLocaleString();
}
</script>

<template>
  <PageShell title="Organization Instructions" icon="i-lucide-scale">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <p class="max-w-prose text-sm text-muted">
        A governance preamble prepended to <strong>every</strong> agent session across your organization —
        chat, scheduled runs, and external invocations. Use it for compliance rules that must take priority
        over individual user and agent preferences (data handling, PII policy, allowed topics). These
        instructions shape behavior; they never grant tools — every tool call is still gated by the policy
        broker.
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
      <div class="flex flex-col gap-2">
        <UTextarea
          class="w-full"
          v-model="preamble"
          data-testid="org-preamble"
          :class="{ over: overLimit }"
          :rows="12"
          spellcheck="true"
          placeholder="e.g. Never include personally identifiable information (PII) in responses. Cite the source document for every factual claim drawn from a connector."
        ></UTextarea>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <ByteCounter :value="preamble.length" :max="MAX_CHARS" />
          <span v-if="updatedBy" class="text-xs text-dimmed">
            Last updated by <span class="font-mono text-xs break-all">{{ updatedBy }}</span>
            <span v-if="updatedAt"> · {{ fmtDate(updatedAt) }}</span>
          </span>
        </div>
      </div>
      <div class="flex flex-wrap items-center justify-end gap-2">
        <UButton
          icon="i-lucide-check"
          data-testid="save-org-instructions"
          :disabled="saving || overLimit || !dirty"
          @click="save"
        >
          {{ saving ? "Saving…" : "Save" }}
        </UButton>
        <UButton color="neutral" variant="outline" :disabled="saving || !dirty" @click="revert">
          Revert
        </UButton>
        <span v-if="dirty" class="text-xs text-warning">Unsaved changes</span>
      </div>
    </template>
  </PageShell>
</template>
