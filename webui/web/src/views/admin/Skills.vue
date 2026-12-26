<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref, onMounted } from "vue";
import { listSkills, upsertSkill, deleteSkill } from "../../api/admin.js";
import DataTable from "../../components/ui/DataTable.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const skills    = ref([]);
const forbidden = ref(false);
const loading   = ref(false);
const error     = ref("");

// edit state: keyed by toolId
const edits = ref({});

// add-custom form state
const customToolId     = ref("");
const customEffectClass = ref("write_external");
const customDescription = ref("");

const EFFECT_CLASSES = [
  "read_internal",
  "write_internal",
  "read_external",
  "write_external",
  "read_pii",
  "write_pii",
  "destructive",
  "send_message",
];

async function load() {
  loading.value   = true;
  error.value     = "";
  forbidden.value = false;
  try {
    const data = await listSkills();
    if (data.forbidden) { forbidden.value = true; return; }
    skills.value = data.skills ?? [];
    // seed edit state from loaded rows
    const map = {};
    for (const s of skills.value) {
      map[s.toolId] = {
        effectClass:  s.effectClass  ?? "",
        description:  s.description  ?? "",
        enabled:      s.enabled      ?? true,
      };
    }
    edits.value = map;
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function editFor(toolId) {
  if (!edits.value[toolId]) {
    edits.value[toolId] = { effectClass: "", description: "", enabled: true };
  }
  return edits.value[toolId];
}

async function save(skill) {
  error.value = "";
  const e = editFor(skill.toolId);
  try {
    const resp = await upsertSkill(skill.toolId, {
      effectClass:  e.effectClass,
      description:  e.description,
      enabled:      e.enabled,
      displayName:  skill.displayName,
    });
    if (resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    if (resp.error) {
      error.value = resp.error;
      return;
    }
    toast("ok", "Skill saved.");
    await load();
  } catch (err) {
    error.value = err.message;
  }
}

async function remove(skill) {
  if (!confirm(`Delete overlay for "${skill.toolId}"? Built-in tools revert to defaults.`)) return;
  error.value = "";
  try {
    const resp = await deleteSkill(skill.toolId);
    if (resp && resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    if (resp && resp.error) {
      error.value = resp.error;
      return;
    }
    toast("ok", "Skill overlay deleted.");
    await load();
  } catch (err) {
    error.value = err.message;
  }
}

async function addCustom() {
  const id = customToolId.value.trim();
  if (!id) { error.value = "tool id is required"; return; }
  error.value = "";
  try {
    const resp = await upsertSkill(id, {
      effectClass: customEffectClass.value,
      description: customDescription.value,
      enabled:     true,
    });
    if (resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    if (resp.error) {
      error.value = resp.error;
      return;
    }
    customToolId.value      = "";
    customEffectClass.value  = "write_external";
    customDescription.value  = "";
    toast("ok", "Skill registered.");
    await load();
  } catch (err) {
    error.value = err.message;
  }
}

const TABLE_COLS = [
  { key: "toolId",       label: "Skill" },
  { key: "executorKind", label: "Type",         width: "80px" },
  { key: "scope",        label: "Scope",        width: "140px" },
  { key: "effectClass",  label: "Effect class", width: "170px" },
  { key: "enabled",      label: "Enabled",      width: "80px" },
  { key: "description",  label: "Description" },
  { key: "_actions",     label: "",             width: "130px" },
];
</script>

<template>
  <PageShell title="Tools" icon="i-lucide-wrench">
    <UAlert color="info" variant="subtle" icon="i-lucide-info">
      <template #description>
        Adding or editing a tool changes the vocabulary only. Invocation still requires an
        <strong>Access Control</strong> grant (<code>can_invoke</code>). Scope is derived by the broker and
        cannot be edited. Built-in effect classes may only be made stricter, not weaker.
      </template>
    </UAlert>
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        v-if="error"
        data-testid="error-banner"
      >
        <template #description>{{ error }}</template>
      </UAlert>
      <!-- Add custom (MCP) skill form -->
      <div class="flex flex-wrap items-center gap-2">
        <UInput
          v-model="customToolId"
          placeholder="mcp:<conn>:<tool>"
          class="w-full sm:w-64"
          data-testid="custom-tool-id"
        />
        <SelectField
          v-model="customEffectClass"
          data-testid="custom-effect-class"
          :items="EFFECT_CLASSES.map((c) => ({ label: c, value: c }))"
          class="w-full sm:w-56"
        />
        <UInput
          v-model="customDescription"
          placeholder="Description (optional)"
          class="w-full sm:w-64"
          data-testid="custom-description"
        />
        <UButton icon="i-lucide-plus" data-testid="custom-add-btn" @click="addCustom">
          Register skill
        </UButton>
      </div>
      <DataTable
        :columns="TABLE_COLS"
        :rows="skills"
        :loading="loading"
        empty-text="No skills configured. Built-in skills are available by default. Register MCP-backed skills above."
        :row-attrs="{ 'data-testid': 'skill-row' }"
      >
        <template #toolId="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ row.toolId }}</div>
        </template>
        <template #executorKind="{ row }">
          <div class="text-muted">{{ row.executorKind || "—" }}</div>
        </template>
        <!-- scope: display-only, never an input (I3) -->
        <template #scope="{ row }">
          <div class="text-muted text-xs">{{ row.scope || "—" }}</div>
        </template>
        <template #effectClass="{ row }">
          <SelectField
            v-model="editFor(row.toolId).effectClass"
            :data-testid="`effect-${row.toolId}`"
            :items="EFFECT_CLASSES.map((c) => ({ label: c, value: c }))"
            class="w-full sm:w-56"
          />
        </template>
        <template #enabled="{ row }">
          <USwitch
            v-model="editFor(row.toolId).enabled"
            :data-testid="`enabled-${row.toolId}`"
            :aria-label="`Enable ${row.toolId}`"
          />
        </template>
        <template #description="{ row }">
          <UInput
            v-model="editFor(row.toolId).description"
            class="w-full sm:w-64"
            placeholder="Description"
            :data-testid="`desc-${row.toolId}`"
          />
        </template>
        <template #_actions="{ row }">
          <div class="flex justify-end">
            <UButton size="sm" :data-testid="`save-${row.toolId}`" @click="save(row)">Save</UButton>
            <UButton
              color="error"
              variant="soft"
              size="sm"
              icon="i-lucide-trash-2"
              :data-testid="`delete-${row.toolId}`"
              @click="remove(row)"
            >
              Delete
            </UButton>
          </div>
        </template>
      </DataTable>
    </template>
  </PageShell>
</template>
