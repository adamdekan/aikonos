<script setup>
import FormField from "../../components/ui/FormField.vue";
import PageShell from "../../components/ui/PageShell.vue";
import { ref } from "vue";
import { get } from "../../api/client.js";

const taskIdInput = ref("");
const steps       = ref([]);
const loading     = ref(false);
const forbidden   = ref(false);
const searched    = ref(false);

async function explain() {
  if (!taskIdInput.value.trim()) return;
  forbidden.value = false;
  loading.value   = true;
  steps.value     = [];
  searched.value  = false;
  try {
    const resp = await get("/admin/decisions/" + encodeURIComponent(taskIdInput.value.trim()));
    if (resp.forbidden) { forbidden.value = true; return; }
    steps.value    = resp.steps ?? [];
    searched.value = true;
  } finally {
    loading.value = false;
  }
}

function outcomeBadgeColor(outcome) {
  const o = (outcome ?? "").toUpperCase();
  if (o === "DENY")   return "error";
  if (o === "ALLOW")  return "success";
  if (o === "INFO")   return "neutral";
  return "warning";
}
</script>

<template>
  <PageShell title="Decision Trace" icon="i-lucide-scroll-text">
    <!-- not-an-admin empty-state -->
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <!-- ── Input form ── -->
      <div class="flex max-w-xl items-end gap-2">
        <FormField label="Task ID">
          <UInput
            data-testid="task-id-input"
            type="text"
            v-model="taskIdInput"
            placeholder="Enter task UUID…"
            class="w-full"
            @keyup.enter="explain"
          />
        </FormField>
        <div class="flex justify-end gap-2">
          <UButton icon="i-lucide-search" data-testid="explain-btn" :disabled="loading" @click="explain">
            Explain
          </UButton>
        </div>
      </div>
      <div v-if="loading" class="text-muted">Loading…</div>
      <!-- ── Empty result ── -->
      <UEmpty
        v-if="searched && steps.length === 0"
        data-testid="no-trace"
        icon="i-lucide-scroll-text"
        description="No decision trace found for this task."
      />
      <!-- ── Steps ── -->
      <div v-if="steps.length > 0" class="flex flex-col gap-3">
        <div
          v-for="step in steps"
          :key="step.seq"
          data-testid="step-row"
          class="flex flex-col gap-3 p-4 rounded-lg border border-default bg-(--bg-elevated)"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-semibold">Step {{ step.seq }}</span>
            <span class="font-mono text-xs break-all">{{ step.tool_id }}</span>
            <span class="text-xs text-muted">{{ step.effect_class }}</span>
            <UBadge :color="outcomeBadgeColor(step.decision)">{{ step.decision }}</UBadge>
          </div>
          <div v-if="step.justification" class="text-sm text-muted">{{ step.justification }}</div>
          <!-- Gates -->
          <div v-if="step.gates && step.gates.length > 0" class="flex flex-col gap-2">
            <div
              v-for="gate in step.gates"
              :key="gate.gate"
              data-testid="gate-row"
              class="flex flex-wrap items-center gap-2 text-sm"
            >
              <span class="min-w-24 font-mono text-xs break-all">{{ gate.gate }}</span>
              <UBadge :color="outcomeBadgeColor(gate.outcome)">{{ gate.outcome }}</UBadge>
              <span v-if="gate.rule_id" class="font-mono text-xs break-all text-muted">{{
                gate.rule_id
              }}</span>
              <span v-if="gate.reason" class="text-muted">{{ gate.reason }}</span>
              <span v-if="gate.detail" class="text-muted">{{ gate.detail }}</span>
            </div>
          </div>
        </div>
      </div>
    </template>
  </PageShell>
</template>
