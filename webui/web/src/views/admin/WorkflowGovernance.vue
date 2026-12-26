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

const sharingAllowed = ref(true);
const updatedBy = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  forbidden.value = false;
  try {
    const data = await getOrgSettings();
    if (data.forbidden) { forbidden.value = true; return; }
    const s = data.settings ?? {};
    sharingAllowed.value = s.workflowSharingAllowed ?? true;
    updatedBy.value = s.updatedBy ?? "";
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

async function setSharing(next) {
  const prev = sharingAllowed.value;
  sharingAllowed.value = next;
  saving.value = true;
  error.value = "";
  try {
    const resp = await updateOrgSettings({ workflowSharingAllowed: next });
    if (resp.forbidden) {
      sharingAllowed.value = prev;
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    sharingAllowed.value = resp.settings?.workflowSharingAllowed ?? next;
    updatedBy.value = resp.settings?.updatedBy ?? updatedBy.value;
    toast("ok", next ? "Workflow sharing allowed." : "Workflow sharing disabled org-wide.");
  } catch (e) {
    sharingAllowed.value = prev;
    error.value = e.message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <PageShell title="Workflow Governance" icon="i-lucide-book-open">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <p class="max-w-prose text-sm text-muted">
        Controls over reusable, user-authored workflows — Aikonos's shareable automation artifact. Authoring
        and running workflows stays governed by the per-user
        <code>skill:workflows</code> grant in Access Control; this page adds org-wide masters on top of that.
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
        data-testid="workflow-sharing-row"
      >
        <div class="flex min-w-0 flex-col gap-1">
          <div class="text-sm font-medium text-highlighted">Allow workflow sharing</div>
          <p class="max-w-prose text-sm text-muted">
            When enabled, a member may publish a proven, success-rated workflow to their groups so teammates
            can run it. Turn this off to keep every workflow private to its author org-wide —
            <code>workflow_publish</code> is refused for everyone, regardless of individual grants. Existing
            published workflows remain, but no new shares can be made.
          </p>
          <p v-if="updatedBy" class="text-xs text-dimmed">
            Last changed by <span class="font-mono text-xs break-all">{{ updatedBy }}</span>
          </p>
        </div>
        <USwitch
          :model-value="sharingAllowed"
          :disabled="saving || loading"
          aria-label="Allow workflow sharing"
          data-testid="workflow-sharing-toggle"
          @update:model-value="setSharing"
        />
      </div>
    </template>
  </PageShell>
</template>
