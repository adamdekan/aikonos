<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref, computed, onMounted } from "vue";
import { listAssignments, assignRole, revokeRole, listMcpConnections, listAgents } from "../../api/admin.js";
import { SECTIONS, subjectRef, principalKind } from "../../sections.js";
import { filterTuples, filterPrincipals } from "../../utils/svc-filter.js";
import DataTable from "../../components/ui/DataTable.vue";
import Modal from "../../components/ui/Modal.vue";
import FormField from "../../components/ui/FormField.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const tuples      = ref([]);
const principals  = ref([]);
const fgaEnabled  = ref(true);
const warnings    = ref([]);
const forbidden   = ref(false);
const loading     = ref(false);
const error       = ref("");

// MCP connection lookup: uuid → name
const mcpConnections = ref([]);
const mcpNameByUuid  = computed(() => {
  const m = {};
  for (const c of mcpConnections.value) m[c.id] = c.name;
  return m;
});

// Agent lookup: uuid → name
const agents        = ref([]);
const agentNameByUuid = computed(() => {
  const m = {};
  for (const a of agents.value) m[a.id] = a.name;
  return m;
});

// Principal display-name lookup: full ref (user:<sub>) → displayName
const displayNameById = computed(() => {
  const m = {};
  for (const p of principals.value) if (p.displayName) m[p.id] = p.displayName;
  return m;
});

// dialog state
const dialogSection = ref(null);   // section object or null (closed)
const dlgRelation   = ref("");
const dlgObject     = ref("");
const dlgSubject    = ref("");
const dlgError      = ref("");

async function loadMcpConnections() {
  try {
    const resp = await listMcpConnections();
    mcpConnections.value = resp?.connections ?? [];
  } catch (_) {
    // forbidden or unavailable — display falls back to short uuid
  }
}

async function loadAgents() {
  try {
    const resp = await listAgents();
    if (resp?.forbidden) return;
    agents.value = resp?.agents ?? [];
  } catch (_) {
    // forbidden or unavailable — display falls back to short uuid
  }
}

async function load() {
  loading.value  = true;
  error.value    = "";
  forbidden.value = false;
  try {
    const [data] = await Promise.all([
      listAssignments(),
      loadMcpConnections(),
      loadAgents(),
    ]);
    if (data.forbidden) { forbidden.value = true; return; }
    tuples.value     = data.tuples     ?? [];
    principals.value = data.principals ?? [];
    fgaEnabled.value = data.fgaEnabled ?? true;
    warnings.value   = data.warnings   ?? [];
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

// ── Filtering tuples by section ───────────────────────────────────────────────

function tuplesForSection(sec) {
  const sectionRows = tuples.value.filter((t) =>
    t.object?.startsWith(sec.objectType + ":"),
  );
  // filterTuples removes service-principal rows: a `user:svc-` subject or
  // `group:svc-` object must not be hand-managed by an admin.
  return filterTuples(sectionRows);
}

// ── Assign dialog ─────────────────────────────────────────────────────────────

function openDialog(sec) {
  dialogSection.value = sec;
  dlgRelation.value   = sec.relations[0].name;
  dlgObject.value     = "";
  dlgSubject.value    = "";
  dlgError.value      = "";
}

function closeDialog() { dialogSection.value = null; }

const currentRel = computed(() =>
  dialogSection.value?.relations.find((r) => r.name === dlgRelation.value),
);

const subjectOptions = computed(() => {
  const kindMatched = principals.value.filter(
    (p) => currentRel.value?.subjects.includes(p.kind),
  );
  // filterPrincipals removes service principals — they must not be hand-assigned;
  // their authority derives solely from the API-key trust path.
  return filterPrincipals(kindMatched);
});

async function submitAssign() {
  dlgError.value = "";
  if (!dlgObject.value || !dlgSubject.value) {
    dlgError.value = "object and subject are required";
    return;
  }
  const kind = principalKind(dlgSubject.value);
  if (!currentRel.value?.subjects.includes(kind)) {
    dlgError.value = `${dlgRelation.value} cannot be granted to a ${kind || "?"}`;
    return;
  }
  try {
    await assignRole({
      user:     subjectRef(dlgSubject.value),
      relation: dlgRelation.value,
      object:   dlgObject.value,
      section:  dialogSection.value?.id ?? 0,
    });
    closeDialog();
    toast("ok", "Assignment saved.");
    await load();
  } catch (e) {
    dlgError.value = e.message;
  }
}

async function revoke(tuple) {
  const subject = displayNameById.value[tuple.user] ?? tuple.user;
  if (!confirm(`Revoke ${tuple.relation} for ${subject} on ${objectLabel(tuple.object)}? This changes who can approve/access at once.`)) return;
  try {
    await revokeRole(tuple);
    toast("ok", "Assignment revoked.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

function shortObj(o) {
  const i = o.indexOf(":");
  return i < 0 ? o : o.slice(i + 1);
}

function objectLabel(o) {
  if (o.startsWith("mcp_connector:")) {
    const uuid = o.slice("mcp_connector:".length);
    return mcpNameByUuid.value[uuid] ?? uuid;
  }
  if (o.startsWith("agent:")) {
    const uuid = o.slice("agent:".length);
    return agentNameByUuid.value[uuid] ?? uuid;
  }
  return shortObj(o);
}

// Returns true when objectLabel resolved to a human name different from the raw ref.
function objectLabelDiffers(o) {
  return objectLabel(o) !== shortObj(o);
}

function sectionTableCols(sec) {
  return [
    { key: "user",     label: "Subject" },
    { key: "relation", label: "Relation" },
    { key: "object",   label: sec.objectColumnLabel ?? "Object" },
    { key: "_actions", label: "",        width: "90px" },
  ];
}
</script>

<template>
  <PageShell title="Roles &amp; Assignments" icon="i-lucide-shield-user">
    <!-- not-an-admin empty-state -->
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <!-- dev allow-all banner -->
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        v-if="!fgaEnabled"
        data-testid="fga-disabled-banner"
      >
        <template #description>
          OpenFGA is disabled — dev allow-all mode. Role assignments are not enforced.
        </template>
      </UAlert>
      <!-- warnings -->
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        v-for="(w, i) in warnings"
        :key="i"
      >
        <template #description>{{ w }}</template>
      </UAlert>
      <!-- error -->
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        v-if="error"
        data-testid="error-banner"
      >
        <template #description>{{ error }}</template>
      </UAlert>
      <!-- sections -->
      <div v-for="(sec, si) in SECTIONS" :key="sec.id" class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span class="text-sm font-semibold text-highlighted">{{ sec.label }}</span>
          <span class="order-last w-full text-sm text-muted sm:order-none sm:w-auto sm:min-w-0 sm:flex-1">
            {{ sec.blurb }}
          </span>
          <UButton icon="i-lucide-plus" class="ms-auto" :data-testid="`assign-btn-${si}`" @click="openDialog(sec)">
            Assign
          </UButton>
        </div>
        <DataTable
          :columns="sectionTableCols(sec)"
          :rows="tuplesForSection(sec)"
          :loading="loading && tuplesForSection(sec).length === 0"
          empty-text="No assignments."
          :row-attrs="{ 'data-testid': 'tuple-row' }"
        >
          <template #user="{ row }">
            <div
              class="font-mono text-xs wrap-break-word"
              :title="
                displayNameById[row.user] && displayNameById[row.user] !== row.user ? row.user : undefined
              "
            >
              {{ displayNameById[row.user] ?? row.user }}
            </div>
          </template>
          <template #relation="{ row }">
            <UBadge>{{ row.relation }}</UBadge>
          </template>
          <template #object="{ row }">
            <div
              class="font-mono text-xs wrap-break-word"
              :title="objectLabelDiffers(row.object) ? row.object : undefined"
            >
              {{ objectLabel(row.object) }}
            </div>
          </template>
          <template #_actions="{ row, index }">
            <div class="flex justify-end">
              <UButton
                color="error"
                variant="soft"
                size="sm"
                icon="i-lucide-trash-2"
                :data-testid="`revoke-${index}`"
                @click="revoke(row)"
              >
                Revoke
              </UButton>
            </div>
          </template>
        </DataTable>
      </div>
    </template>
    <!-- Assign dialog -->
    <Modal
      :open="!!dialogSection"
      :title="dialogSection ? `Assign — ${dialogSection.label}` : ''"
      @close="closeDialog"
    >
      <div v-if="dialogSection" data-testid="assign-dialog" class="flex flex-col gap-4">
        <p class="text-xs text-muted">{{ dialogSection.blurb }}</p>
        <FormField label="Relation">
          <SelectField
            v-model="dlgRelation"
            :items="[...dialogSection.relations.map((r) => ({ label: r.name, value: r.name }))]"
            class="w-full sm:w-56"
          />
        </FormField>
        <FormField group :label="`Object (${dialogSection.objectType}:…)`">
          <SelectField
            v-if="dialogSection.objectType === 'mcp_connector'"
            data-testid="dialog-object-select"
            v-model="dlgObject"
            placeholder="Select a connection…"
            :items="mcpConnections.map((c) => ({ label: c.name, value: `mcp_connector:${c.id}` }))"
            class="w-full sm:w-56"
          />
          <UInput
            v-else
            data-testid="dialog-object"
            v-model="dlgObject"
            :placeholder="`${dialogSection.objectType}:…`"
          />
        </FormField>
        <FormField :label="`Subject (${currentRel?.subjects.join(' / ')})`" :error="dlgError">
          <UInput
            data-testid="dialog-subject"
            v-model="dlgSubject"
            list="subj-list"
            placeholder="user:alice@example.com"
          />
          <datalist id="subj-list">
            <option v-for="p in subjectOptions" :key="p.id" :value="p.id">{{ p.displayName }}</option>
          </datalist>
        </FormField>
      </div>
      <template #footer>
        <UButton color="neutral" variant="ghost" @click="closeDialog">Cancel</UButton>
        <UButton data-testid="dialog-submit" @click="submitAssign">Assign</UButton>
      </template>
    </Modal>
  </PageShell>
</template>
