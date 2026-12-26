<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import { getOrgSettings, updateOrgSettings } from "../../api/admin.js";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

// The disableable effect classes. Names must match the broker's EffectClass
// enum (planv1.EffectClass.String()). READ_ONLY / WRITE_LOCAL are deliberately
// not exposed — disabling them would break ordinary agent operation.
const CAPABILITIES = [
  {
    id: "NETWORK_EGRESS",
    label: "Network egress",
    desc: "Tools that make arbitrary outbound network calls (e.g. web.fetch). Disabling stops agents from reaching external hosts.",
  },
  {
    id: "WRITE_EXTERNAL",
    label: "External writes",
    desc: "Tools that write outside Aikonos — email, external APIs, connector writes. Disabling makes all agents read-only toward third-party systems.",
  },
  {
    id: "CREDENTIAL_ACCESS",
    label: "Credential access",
    desc: "Tools that read secrets, tokens, or keys. Disabling blocks any tool classified as credential-reading.",
  },
  {
    id: "DESTRUCTIVE",
    label: "Destructive actions",
    desc: "Tools that delete, truncate, or disable resources. Disabling blocks destructive operations org-wide.",
  },
];

const forbidden = ref(false);
const loading = ref(false);
const error = ref("");
const saving = ref(false);

const disabled = ref(new Set());
const updatedBy = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  forbidden.value = false;
  try {
    const data = await getOrgSettings();
    if (data.forbidden) { forbidden.value = true; return; }
    const s = data.settings ?? {};
    disabled.value = new Set(s.disabledEffectClasses ?? []);
    updatedBy.value = s.updatedBy ?? "";
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

// Toggle semantics: the switch shows "allowed" (on). Turning it off disables
// the capability org-wide (adds the class to the disabled set).
async function setAllowed(classId, allowed) {
  const prev = new Set(disabled.value);
  if (allowed) disabled.value.delete(classId);
  else disabled.value.add(classId);
  disabled.value = new Set(disabled.value);
  saving.value = true;
  error.value = "";
  try {
    const resp = await updateOrgSettings({ disabledEffectClasses: [...disabled.value] });
    if (resp.forbidden) { disabled.value = prev; error.value = resp.error || "You are not a tenant admin."; return; }
    disabled.value = new Set(resp.settings?.disabledEffectClasses ?? []);
    updatedBy.value = resp.settings?.updatedBy ?? updatedBy.value;
    toast("ok", allowed ? "Capability enabled." : "Capability disabled org-wide.");
  } catch (e) {
    disabled.value = prev;
    error.value = e.message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <PageShell title="Capabilities" icon="i-lucide-shield">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <p class="max-w-prose text-sm text-muted">
        Org-wide master switches over broad classes of tool behavior, keyed on each tool's authoritative
        <strong>effect class</strong>. Turning a capability off denies every tool in that class at the
        broker's invocation boundary — above and before per-user grants, agent skills, and approvals. This is
        a kill-switch, not a grant: it can only remove access, never add it.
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
        <div
          v-for="c in CAPABILITIES"
          :key="c.id"
          class="flex items-start justify-between gap-6 p-4 rounded-lg border border-default bg-(--bg-elevated)"
          :data-testid="`cap-${c.id}`"
        >
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2 text-sm font-medium text-highlighted">
              {{ c.label }}
              <code class="text-xs font-normal text-muted">{{ c.id }}</code>
              <UBadge v-if="disabled.has(c.id)" color="error">Disabled</UBadge>
            </div>
            <p class="mt-1 max-w-prose text-sm text-muted">{{ c.desc }}</p>
          </div>
          <USwitch
            :model-value="!disabled.has(c.id)"
            :disabled="saving || loading"
            :aria-label="`Allow ${c.label}`"
            :data-testid="`cap-toggle-${c.id}`"
            @update:model-value="(v) => setAllowed(c.id, v)"
          />
        </div>
      </div>
      <p v-if="updatedBy" class="text-xs text-dimmed">
        Last changed by <span class="font-mono text-xs break-all">{{ updatedBy }}</span>
      </p>
    </template>
  </PageShell>
</template>
