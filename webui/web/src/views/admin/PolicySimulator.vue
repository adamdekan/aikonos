<script setup>
import FormField from "../../components/ui/FormField.vue";
import PageShell from "../../components/ui/PageShell.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref } from "vue";
import { post } from "../../api/client.js";

const subjectUserId = ref("");
const toolId        = ref("");
const effectClass   = ref("READ_ONLY");
const host          = ref("");
const readsSensitive = ref(false);
const fgaObject     = ref("");

const outcome   = ref(null);
const gates     = ref([]);
const loading   = ref(false);
const forbidden = ref(false);
const simulated = ref(false);

async function simulate() {
  if (!subjectUserId.value.trim() || !toolId.value.trim()) return;
  forbidden.value = false;
  loading.value   = true;
  outcome.value   = null;
  gates.value     = [];
  simulated.value = false;
  try {
    const body = {
      subjectUserId:  subjectUserId.value.trim(),
      toolId:         toolId.value.trim(),
      effectClass:    effectClass.value,
      readsSensitive: readsSensitive.value,
    };
    if (host.value.trim())      body.host      = host.value.trim();
    if (fgaObject.value.trim()) body.fgaObject = fgaObject.value.trim();

    const resp = await post("/admin/policy/simulate", { body });
    if (resp.forbidden) { forbidden.value = true; return; }
    outcome.value   = resp.outcome ?? null;
    gates.value     = resp.gates   ?? [];
    simulated.value = true;
  } finally {
    loading.value = false;
  }
}

function outcomeBadgeColor(o) {
  const v = (o ?? "").toUpperCase();
  if (v === "DENY")         return "error";
  if (v === "ALLOW")        return "success";
  if (v === "INFO")         return "neutral";
  return "warning";
}
</script>

<template>
  <PageShell title="Policy Simulator" icon="i-lucide-scroll-text">
    <!-- not-an-admin empty-state -->
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <!-- ── Input form ── -->
      <div class="grid gap-4 p-4 sm:grid-cols-2 rounded-lg border border-default bg-(--bg-elevated)">
        <FormField label="Subject user ID">
          <UInput
            data-testid="subject-user-id"
            type="text"
            v-model="subjectUserId"
            placeholder="alice@example.com"
            class="w-full"
            @keyup.enter="simulate"
          />
        </FormField>
        <FormField label="Tool ID">
          <UInput
            data-testid="tool-id"
            type="text"
            v-model="toolId"
            placeholder="web.fetch"
            class="w-full"
            @keyup.enter="simulate"
          />
        </FormField>
        <FormField label="Effect class">
          <SelectField
            data-testid="effect-class"
            v-model="effectClass"
            :items="[
              { label: 'READ_ONLY', value: 'READ_ONLY' },
              { label: 'WRITE_LOCAL', value: 'WRITE_LOCAL' },
              { label: 'WRITE_EXTERNAL', value: 'WRITE_EXTERNAL' },
              { label: 'NETWORK_EGRESS', value: 'NETWORK_EGRESS' },
              { label: 'CREDENTIAL_ACCESS', value: 'CREDENTIAL_ACCESS' },
              { label: 'DESTRUCTIVE', value: 'DESTRUCTIVE' },
              { label: 'INFRASTRUCTURE', value: 'INFRASTRUCTURE' },
            ]"
            class="w-full"
          />
        </FormField>
        <FormField label="Host (optional, for web egress)">
          <UInput
            data-testid="host"
            type="text"
            v-model="host"
            placeholder="example.com"
            class="w-full"
            @keyup.enter="simulate"
          />
        </FormField>
        <FormField label="FGA object (optional)">
          <UInput
            data-testid="fga-object"
            type="text"
            v-model="fgaObject"
            placeholder="document:doc-123"
            class="w-full"
            @keyup.enter="simulate"
          />
        </FormField>
        <div class="flex flex-col gap-1.5 justify-end">
          <USwitch
            label="Reads sensitive data"
            data-testid="reads-sensitive"
            v-model="readsSensitive"
            aria-label="Reads sensitive data"
          />
        </div>
        <div class="flex justify-end gap-2 sm:col-span-2">
          <UButton icon="i-lucide-play" data-testid="simulate-btn" :disabled="loading" @click="simulate">
            Simulate
          </UButton>
        </div>
      </div>
      <div v-if="loading" class="text-muted">Simulating…</div>
      <!-- ── Result ── -->
      <template v-if="simulated">
        <div class="flex items-center gap-3">
          <span class="text-sm font-medium">Aggregate outcome</span>
          <UBadge data-testid="outcome-badge" :color="outcomeBadgeColor(outcome)">
            {{ outcome }}
          </UBadge>
        </div>
        <div v-if="gates.length > 0" class="flex flex-col gap-2">
          <div
            v-for="(gate, index) in gates"
            :key="gate.gate + '-' + index"
            data-testid="gate-row"
            class="flex flex-wrap items-center gap-2 text-sm"
          >
            <span class="min-w-24 font-mono text-xs break-all">{{ gate.gate }}</span>
            <UBadge :color="outcomeBadgeColor(gate.outcome)">{{ gate.outcome }}</UBadge>
            <span v-if="gate.rule_id" class="font-mono text-xs break-all text-muted">{{ gate.rule_id }}</span>
            <span v-if="gate.reason" class="text-muted">{{ gate.reason }}</span>
            <span v-if="gate.detail" class="text-muted">{{ gate.detail }}</span>
          </div>
        </div>
      </template>
    </template>
  </PageShell>
</template>
