<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import { getOrgSettings, updateOrgSettings } from "../../api/admin.js";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const forbidden = ref(false);
const loading = ref(false);
const error = ref("");
const saving = ref(false);

const unattendedAllowed = ref(true);
const updatedBy = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  forbidden.value = false;
  try {
    const data = await getOrgSettings();
    if (data.forbidden) { forbidden.value = true; return; }
    const s = data.settings ?? {};
    unattendedAllowed.value = s.unattendedAllowed ?? true;
    updatedBy.value = s.updatedBy ?? "";
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function setUnattended(next) {
  const prev = unattendedAllowed.value;
  unattendedAllowed.value = next; // optimistic
  saving.value = true;
  error.value = "";
  try {
    const resp = await updateOrgSettings({ unattendedAllowed: next });
    if (resp.forbidden) {
      unattendedAllowed.value = prev;
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    unattendedAllowed.value = resp.settings?.unattendedAllowed ?? next;
    updatedBy.value = resp.settings?.updatedBy ?? updatedBy.value;
    toast("ok", next ? "Unattended mode allowed." : "Unattended mode disabled org-wide.");
  } catch (e) {
    unattendedAllowed.value = prev; // rollback
    error.value = e.message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <PageShell title="Automation Controls" icon="i-lucide-bot">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <p class="max-w-prose text-sm text-muted">
        Org-wide controls over how much your agents may act without a human in the loop. These settings sit
        above per-agent configuration — when a control is off here, no agent can opt back into it.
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
        data-testid="unattended-row"
      >
        <div class="flex min-w-0 flex-col gap-1">
          <div class="text-sm font-medium text-highlighted">Allow unattended (auto-approve) mode</div>
          <p class="max-w-prose text-sm text-muted">
            When enabled, agents configured with <code>approval_mode: auto</code> may invoke tools without
            per-action approval during interactive chat. This increases exposure to prompt injection — content
            from a fetched page or connector could steer the agent to act without a person confirming. Turn
            this off to force every interactive run through human-in-the-loop approval, regardless of agent
            configuration.
          </p>
          <p v-if="updatedBy" class="text-xs text-dimmed">
            Last changed by <span class="font-mono text-xs break-all">{{ updatedBy }}</span>
          </p>
        </div>
        <USwitch
          :model-value="unattendedAllowed"
          :disabled="saving || loading"
          aria-label="Allow unattended auto-approve mode"
          data-testid="unattended-toggle"
          @update:model-value="setUnattended"
        />
      </div>
    </template>
  </PageShell>
</template>
