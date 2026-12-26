<script setup>
import PageShell from "../components/ui/PageShell.vue";
import ErrorBanner from "../components/ui/ErrorBanner.vue";
import FormField from "../components/ui/FormField.vue";
import SelectField from "../components/ui/SelectField.vue";
import { ref, computed, onMounted } from "vue";
import RecurrenceSelector from "../components/RecurrenceSelector.vue";
import { listSchedules, createSchedule, updateSchedule, pauseSchedule, resumeSchedule, revokeSchedule, extendSchedule, deleteSchedule } from "../api/schedules.js";
import { describeCron } from "../lib/cron.js";
import { useAgentsStore } from "../store/agents.js";

const agentsStore = useAgentsStore();
const agentNameById = computed(() => Object.fromEntries(agentsStore.assigned.map(a => [a.id, a.name])));

const schedules = ref([]);
const error = ref("");

// New-schedule form state
const newPrompt   = ref("");
const newKind     = ref("CRON");
const newCron     = ref("0 9 * * *"); // daily 09:00 — valid default if submitted untouched
const newRunAt    = ref("");
const newActor    = ref(""); // "" = no agent; the broker's identity.obo=enforce rejects that
// Standing approvals: gated calls to these tools run unattended without a
// human. None unless the user ticks them (L-25).
const PREAPPROVABLE = ["web.fetch", "doc.read", "doc.write"];
const newTools    = ref([]);

// Exactly one agent → preselect it; several → make the user choose.
function defaultActor() {
  newActor.value = agentsStore.assigned.length === 1 ? agentsStore.assigned[0].id : "";
}

// datetime-local is naive local time; the server reads a bare string as UTC,
// so send an absolute instant.
function localInputToIso(v) {
  return v ? new Date(v).toISOString() : undefined;
}

// Inline-edit state (one row at a time)
const editingId   = ref(null);
const editPrompt  = ref("");
const editKind    = ref("CRON");
const editCron    = ref("0 9 * * *");
const editRunAt   = ref("");
const editActor   = ref("");
let   editActorWas = ""; // sent only when changed, so a timing edit never re-checks the actor
const editTools   = ref([]);
// The edit checklist: the usual choices plus whatever the row already stores
// (older schedules carry a hidden baseline), so each can be unticked (L-25).
function editToolChoices(s) {
  return [...new Set([...PREAPPROVABLE, ...(s.approvedTools ?? [])])];
}

// ISO → the local "YYYY-MM-DDTHH:mm" that <input type="datetime-local"> wants.
function isoToLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function startEdit(s) {
  editingId.value  = s.id;
  editPrompt.value = s.prompt ?? "";
  editKind.value   = s.kind === "ONCE" ? "ONCE" : "CRON";
  editCron.value   = s.cronExpr || "0 9 * * *";
  editRunAt.value  = s.kind === "ONCE" ? isoToLocalInput(s.nextFireAt) : "";
  editActor.value  = editActorWas = s.actorAgentId ?? "";
  editTools.value  = [...(s.approvedTools ?? [])]; // resent as ticked: an absent list would clear them
}

function cancelEdit() {
  editingId.value = null;
}

// Workflow-mode rows carry a non-empty lineage id; prompt/approvedTools are
// always empty on them (the workflow binding + inputs are immutable after
// create — ).
function isWorkflowRow(s) {
  return !!(s.workflowLineageId && s.workflowLineageId.trim() !== "");
}

async function saveEdit(id) {
  error.value = "";
  try {
    const result = await updateSchedule(id, {
      prompt:        editPrompt.value.trim(),
      kind:          editKind.value,
      cronExpr:      editKind.value === "CRON" ? editCron.value.trim() : "",
      runAt:         editKind.value === "ONCE" ? localInputToIso(editRunAt.value) : undefined,
      approvedTools: [...editTools.value],
      actorAgentId:  editActor.value !== editActorWas ? editActor.value : undefined,
    });
    if (result.schedule) updateRow(result.schedule);
    editingId.value = null;
  } catch (e) {
    error.value = e.message || "Failed to update schedule";
  }
}

async function load() {
  error.value = "";
  try {
    const data = await listSchedules();
    schedules.value = data.schedules ?? [];
  } catch (e) {
    error.value = e.message || "Failed to load schedules";
  }
}

async function submit() {
  error.value = "";
  try {
    const result = await createSchedule({
      prompt:        newPrompt.value.trim(),
      kind:          newKind.value,
      cronExpr:      newKind.value === "CRON" ? newCron.value.trim() : "",
      runAt:         newKind.value === "ONCE" ? localInputToIso(newRunAt.value) : undefined,
      approvedTools: [...newTools.value],
      actorAgentId:  newActor.value,
    });
    if (result.schedule) {
      schedules.value.push(result.schedule);
    }
    newPrompt.value = "";
    newCron.value   = "0 9 * * *";
    newRunAt.value  = "";
    newTools.value  = [];
  } catch (e) {
    error.value = e.message || "Failed to create schedule";
  }
}

async function pause(id) {
  error.value = "";
  try {
    const result = await pauseSchedule(id);
    if (result.schedule) updateRow(result.schedule);
  } catch (e) {
    error.value = e.message || "Failed to pause";
  }
}

async function resume(id) {
  error.value = "";
  try {
    const result = await resumeSchedule(id);
    if (result.schedule) updateRow(result.schedule);
  } catch (e) {
    error.value = e.message || "Failed to resume";
  }
}

async function revoke(id) {
  error.value = "";
  try {
    const result = await revokeSchedule(id);
    if (result.schedule) updateRow(result.schedule);
  } catch (e) {
    error.value = e.message || "Failed to revoke";
  }
}

async function extend(id) {
  error.value = "";
  try {
    const result = await extendSchedule(id);
    if (result.schedule) updateRow(result.schedule);
  } catch (e) {
    error.value = e.message || "Failed to extend";
  }
}

function delegationExpired(s) {
  return !!s.delegationExpiresAt && new Date(s.delegationExpiresAt) <= new Date();
}

async function remove(id) {
  error.value = "";
  try {
    await deleteSchedule(id);
    schedules.value = schedules.value.filter(s => s.id !== id);
  } catch (e) {
    error.value = e.message || "Failed to delete";
  }
}

function updateRow(updated) {
  const idx = schedules.value.findIndex(s => s.id === updated.id);
  if (idx !== -1) schedules.value[idx] = updated;
}

onMounted(() => {
  load();
  agentsStore.refresh().then(defaultActor); // store swallows its own errors
});
const KIND_ITEMS = [
  { label: "Recurring (cron)", value: "CRON" },
  { label: "One-off", value: "ONCE" },
];

// `current` is the row's own agent, which may no longer be assigned to the user.
function actorItems(current = "") {
  return [
    { label: "No agent", value: "" },
    ...(current && !agentNameById.value[current] ? [{ label: current, value: current }] : []),
    ...agentsStore.assigned.map((a) => ({ label: a.name, value: a.id })),
  ];
}

function toggled(list, item) {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}
</script>

<template>
  <PageShell title="Schedules" icon="i-lucide-clock">
    <ErrorBanner v-if="error" :message="error" />
    <!-- Create form -->
    <form
      class="flex flex-col gap-4 p-4 rounded-lg border border-default bg-(--bg-elevated)"
      data-testid="create-schedule-form"
      @submit.prevent="submit"
    >
      <h3 class="text-sm font-semibold text-highlighted">New schedule</h3>
      <FormField label="Prompt">
        <UTextarea
          v-model="newPrompt"
          class="w-full"
          placeholder="What should the agent do?"
          :rows="2"
          autoresize
          data-testid="new-prompt"
          required
        />
      </FormField>
      <div class="grid gap-4 sm:grid-cols-2">
        <FormField label="Runs">
          <SelectField v-model="newKind" data-testid="new-kind" :items="KIND_ITEMS" class="w-full" />
        </FormField>
        <FormField label="Acts as">
          <SelectField v-model="newActor" data-testid="new-actor" :items="actorItems()" class="w-full" />
        </FormField>
      </div>
      <RecurrenceSelector v-if="newKind === 'CRON'" v-model="newCron" />
      <FormField v-else label="Run at">
        <UInput
          v-model="newRunAt"
          class="w-full sm:w-64"
          type="datetime-local"
          data-testid="new-run-at"
        />
      </FormField>
      <FormField
        group
        label="Pre-approve when it runs unattended (no one is asked)"
        data-testid="new-tools"
      >
        <div class="flex flex-wrap gap-x-5 gap-y-2">
          <UCheckbox
            v-for="t in PREAPPROVABLE"
            :key="t"
            :model-value="newTools.includes(t)"
            :label="t"
            :ui="{ label: 'font-mono' }"
            :data-testid="`new-tool-${t}`"
            @update:model-value="newTools = toggled(newTools, t)"
          />
        </div>
      </FormField>
      <div class="flex justify-end">
        <UButton icon="i-lucide-plus" type="submit" label="Create" />
      </div>
    </form>
    <!-- Schedule list -->
    <UEmpty
      v-if="schedules.length === 0 && !error"
      icon="i-lucide-clock"
      description="No schedules yet."
    />
    <ul class="flex flex-col gap-2">
      <li
        v-for="s in schedules"
        :key="s.id"
        class="flex flex-col gap-3 p-4 sm:flex-row sm:items-start rounded-lg border border-default bg-(--bg-elevated)"
        data-testid="schedule-row"
      >
        <!-- Inline edit form (same controls as the create form) -->
        <div
          v-if="editingId === s.id"
          class="flex min-w-0 flex-1 flex-col gap-3"
          :data-testid="`edit-form-${s.id}`"
        >
          <UTextarea
            class="w-full"
            v-if="!isWorkflowRow(s)"
            v-model="editPrompt"
            :rows="2"
            :data-testid="`edit-prompt-${s.id}`"
          />
          <div class="grid gap-3 sm:grid-cols-2">
            <FormField label="Runs">
              <SelectField
                v-model="editKind"
                :data-testid="`edit-kind-${s.id}`"
                :items="KIND_ITEMS"
                class="w-full"
              />
            </FormField>
            <FormField label="Acts as">
              <SelectField
                v-model="editActor"
                :data-testid="`edit-actor-${s.id}`"
                :items="actorItems(s.actorAgentId)"
                class="w-full"
              />
            </FormField>
          </div>
          <RecurrenceSelector v-if="editKind === 'CRON'" v-model="editCron" />
          <FormField v-else label="Run at">
            <UInput
              v-model="editRunAt"
              class="w-full sm:w-64"
              type="datetime-local"
              :data-testid="`edit-run-at-${s.id}`"
            />
          </FormField>
          <FormField
            v-if="!isWorkflowRow(s)"
            group
            label="Pre-approve when it runs unattended (no one is asked)"
            :data-testid="`edit-tools-${s.id}`"
          >
            <div class="flex flex-wrap gap-x-5 gap-y-2">
              <UCheckbox
                v-for="t in editToolChoices(s)"
                :key="t"
                :model-value="editTools.includes(t)"
                :label="t"
                :ui="{ label: 'font-mono' }"
                :data-testid="`edit-tool-${s.id}-${t}`"
                @update:model-value="editTools = toggled(editTools, t)"
              />
            </div>
          </FormField>
        </div>
        <div v-else class="flex min-w-0 flex-1 flex-col gap-1.5">
          <span v-if="isWorkflowRow(s)" class="text-sm text-highlighted">
            <UBadge color="primary" data-testid="workflow-badge">Workflow</UBadge>
            {{ s.workflowDisplayName || "(deleted workflow)" }}
          </span>
          <span v-else class="text-sm text-highlighted">{{ s.prompt }}</span>
          <span class="flex flex-wrap items-center gap-2 text-xs text-muted">
            <UBadge :color="s.state === 'ACTIVE' ? 'success' : 'neutral'">{{ s.state }}</UBadge>
            <UBadge>{{ s.kind }}</UBadge>
            <span v-if="s.cronExpr" class="font-mono text-xs break-all" :title="s.cronExpr">{{
              describeCron(s.cronExpr)
            }}</span>
          </span>
          <span v-if="s.nextFireAt" class="text-xs text-muted">
            Next: {{ new Date(s.nextFireAt).toLocaleString() }}
          </span>
          <span class="text-xs text-muted" :data-testid="`delegation-${s.id}`">
            Acts as {{ s.actorAgentId ? agentNameById[s.actorAgentId] || s.actorAgentId : "no agent" }}
            <template v-if="s.delegationRevokedAt">
              · Revoked {{ new Date(s.delegationRevokedAt).toLocaleString()
              }}{{ s.delegationRevokedBy ? ` by ${s.delegationRevokedBy}` : "" }}
            </template>
            <UBadge
              v-else-if="delegationExpired(s)"
              color="error"
              :data-testid="`delegation-expired-${s.id}`"
            >
              Delegation expired {{ new Date(s.delegationExpiresAt).toLocaleDateString() }}
            </UBadge>
            <template v-else-if="s.delegationExpiresAt">
              · Delegation until {{ new Date(s.delegationExpiresAt).toLocaleDateString() }}
            </template>
          </span>
          <span
            v-if="s.approvedTools?.length"
            class="text-xs text-muted"
            :data-testid="`approved-tools-${s.id}`"
          >
            Pre-approved: <code>{{ s.approvedTools.join(", ") }}</code>
          </span>
        </div>
        <div v-if="editingId === s.id" class="flex shrink-0 items-center gap-1">
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-check"
            :data-testid="`save-${s.id}`"
            :aria-label="`Save ${s.id}`"
            @click="saveEdit(s.id)"
          ></UButton>
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-x"
            :data-testid="`cancel-edit-${s.id}`"
            :aria-label="`Cancel editing ${s.id}`"
            @click="cancelEdit"
          ></UButton>
        </div>
        <div v-else class="flex shrink-0 items-center gap-1">
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-pencil"
            :data-testid="`edit-${s.id}`"
            :aria-label="`Edit ${s.id}`"
            @click="startEdit(s)"
          ></UButton>
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-pause"
            v-if="s.state === 'ACTIVE'"
            :data-testid="`pause-${s.id}`"
            :aria-label="`Pause ${s.id}`"
            @click="pause(s.id)"
          ></UButton>
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-play"
            v-else-if="s.state === 'PAUSED' && !s.delegationRevokedAt && !delegationExpired(s)"
            :data-testid="`resume-${s.id}`"
            :aria-label="`Resume ${s.id}`"
            @click="resume(s.id)"
          ></UButton>
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            icon="i-lucide-plus"
            v-if="!s.delegationRevokedAt"
            :data-testid="`extend-${s.id}`"
            :aria-label="`Extend delegation ${s.id}`"
            title="Extend delegation by 90 days from today"
            @click="extend(s.id)"
          ></UButton>
          <UButton
            color="error"
            variant="ghost"
            size="sm"
            icon="i-lucide-shield"
            v-if="!s.delegationRevokedAt"
            :data-testid="`revoke-${s.id}`"
            :aria-label="`Revoke delegation ${s.id}`"
            title="Revoke delegation (cannot be resumed)"
            @click="revoke(s.id)"
          ></UButton>
          <UButton
            color="error"
            variant="ghost"
            size="sm"
            icon="i-lucide-trash-2"
            :data-testid="`delete-${s.id}`"
            :aria-label="`Delete ${s.id}`"
            @click="remove(s.id)"
          ></UButton>
        </div>
      </li>
    </ul>
  </PageShell>
</template>
