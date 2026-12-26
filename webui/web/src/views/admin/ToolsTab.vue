<script setup>
import DataTable from "../../components/ui/DataTable.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref, computed, inject } from "vue";
import { effectiveSkills } from "./access-derive.js";
import { ACCESS_CTX } from "./useAccessControl.js";

const ctx = inject(ACCESS_CTX);
const {
  loading, tuples, principals, derivedGroups, skills,
  skillScope, isRegisteredSkill, userName,
  doAssign, doRevoke, mutating,
} = ctx;

// ── tab-local state ───────────────────────────────────────────────────────────

const selectedSkillId = ref(null);
const skillSearch     = ref("");

// All skill ids: union of registry + any skill referenced in tuples (stale grants)
const allSkillIds = computed(() => {
  const ids = new Set(skills.value.map((s) => s.toolId));
  for (const t of tuples.value) {
    if (t.object.startsWith("skill:")) ids.add(t.object.slice("skill:".length));
    if (t.user.startsWith("skill:"))   ids.add(t.user.slice("skill:".length));
  }
  return [...ids].sort();
});

const filteredSkills = computed(() => {
  const q = skillSearch.value.toLowerCase();
  if (!q) return allSkillIds.value;
  return allSkillIds.value.filter((id) => id.toLowerCase().includes(q));
});

function selectSkill(toolId) {
  selectedSkillId.value = toolId;
}

// Groups that have been granted this skill (via group#member → permitted_group → skill:<id>)
const selectedSkillGroups = computed(() => {
  if (!selectedSkillId.value) return [];
  const obj = `skill:${selectedSkillId.value}`;
  return tuples.value
    .filter((t) => t.object === obj && t.relation === "permitted_group" && t.user.includes("#member"))
    .map((t) => {
      const raw = t.user; // "group:<name>#member"
      const name = raw.replace(/^group:/, "").replace(/#member$/, "");
      return name;
    })
    .sort();
});

// Users with effective access to this skill, with provenance
const selectedSkillUsers = computed(() => {
  if (!selectedSkillId.value) return [];
  const sid = selectedSkillId.value;
  // For each user principal, check if they have effective access to this skill
  const result = [];
  for (const p of principals.value.filter((p) => p.kind === "user" || p.id.startsWith("user:"))) {
    const eff = effectiveSkills(p.id, tuples.value);
    const match = eff.find((s) => s.skillId === sid);
    if (match) result.push({ userRef: p.id, provenance: match.provenance });
  }
  return result.sort((a, b) => a.userRef < b.userRef ? -1 : 1);
});

// Groups not yet granted this skill (for the grant-to-group dropdown)
const skillGrantDropOptions = computed(() => {
  if (!selectedSkillId.value) return [];
  const granted = new Set(selectedSkillGroups.value);
  return derivedGroups.value.filter((g) => !granted.has(g.name));
});

async function grantSkillToGroup(groupName) {
  if (!selectedSkillId.value) return;
  await doAssign(`group:${groupName}#member`, "permitted_group", `skill:${selectedSkillId.value}`);
}

async function revokeSkillFromGroup(groupName) {
  if (!selectedSkillId.value) return;
  await doRevoke(`group:${groupName}#member`, "permitted_group", `skill:${selectedSkillId.value}`);
}

const ACCESS_COLS = [
  { key: "user", label: "User" },
  { key: "provenance", label: "Provenance" },
];
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]" data-testid="pane-Tools">
    <div
      class="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-lg border border-default p-2 lg:max-h-[70vh]"
    >
      <UInput
        v-model="skillSearch"
        icon="i-lucide-search"
        class="w-full"
        placeholder="Search tools…"
        data-testid="skill-search"
      />
      <div v-if="loading" class="px-2 py-4 text-sm text-muted">Loading…</div>
      <UButton
        v-for="toolId in filteredSkills"
        :key="toolId"
        color="neutral"
        :variant="selectedSkillId === toolId ? 'soft' : 'ghost'"
        :class="['w-full shrink-0 flex-col items-start gap-0', selectedSkillId === toolId && 'active']"
        :aria-pressed="selectedSkillId === toolId"
        :data-testid="`skill-row-${toolId}`"
        @click="selectSkill(toolId)"
      >
        <span class="max-w-full truncate text-highlighted font-mono text-xs break-all">{{ toolId }}</span>
        <span v-if="skillScope(toolId)" class="max-w-full truncate text-xs font-normal text-muted">{{
          skillScope(toolId)
        }}</span>
        <span
          v-if="!isRegisteredSkill(toolId)"
          class="max-w-full truncate text-xs font-normal text-muted text-warning"
          >(unregistered)</span
        >
      </UButton>
      <div v-if="!loading && filteredSkills.length === 0" class="px-2 py-4 text-sm text-muted">No tools.</div>
    </div>
    <div class="min-w-0 rounded-lg border border-default" data-testid="tool-detail-pane">
      <div v-if="!selectedSkillId" class="p-8 text-center text-sm text-muted">
        Select a tool to view details.
      </div>
      <template v-else>
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-base font-semibold text-highlighted font-mono text-xs break-all">
            {{ selectedSkillId }}
          </div>
          <div class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
            <span v-if="skillScope(selectedSkillId)">
              scope: <span class="font-mono text-xs break-all">{{ skillScope(selectedSkillId) }}</span>
            </span>
            <span v-if="!isRegisteredSkill(selectedSkillId)" class="text-warning">
              Stale grant — tool not in registry
            </span>
          </div>
        </div>
        <!-- Groups that can invoke -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Groups that can invoke</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge
              v-for="gname in selectedSkillGroups"
              :key="gname"
              color="info"
              variant="outline"
              size="md"
              class="gap-1"
              :data-testid="`skill-group-chip-${gname}`"
            >
              {{ gname }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Revoke from group"
                :disabled="mutating"
                @click="revokeSkillFromGroup(gname)"
                title="Revoke from group"
                :data-testid="`revoke-skill-group-${gname}`"
              ></UButton>
            </UBadge>
            <span v-if="selectedSkillGroups.length === 0" class="text-sm text-dimmed"
              >No groups granted.</span
            >
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <SelectField
              :disabled="mutating"
              model-value=""
              @update:model-value="grantSkillToGroup"
              data-testid="grant-skill-to-group-select"
              placeholder="Grant to group…"
              searchable
              :items="
                skillGrantDropOptions.map((g) => ({
                  label: g.name,
                  value: g.name,
                  testid: `grant-skill-opt-${g.name}`,
                }))
              "
              class="w-full sm:w-72"
            />
          </div>
        </div>
        <!-- Users with access (derived) -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Users with access</div>
          <div class="text-xs text-muted">
            Access flows through group membership. Direct user grants are shown if present in the store.
          </div>
          <DataTable v-if="selectedSkillUsers.length > 0" :columns="ACCESS_COLS" :rows="selectedSkillUsers">
            <template #user="{ row }">{{ userName(row.userRef) }}</template>
            <template #provenance="{ row }">
              <div class="flex flex-wrap gap-1">
                <UBadge
                  v-for="(prov, pi) in row.provenance"
                  :key="pi"
                  :color="prov.kind === 'direct' ? 'warning' : 'neutral'"
                >
                  {{ prov.kind === "direct" ? "direct" : `via ${prov.group}` }}
                </UBadge>
              </div>
            </template>
          </DataTable>
          <div v-else class="text-sm text-dimmed">No users have access to this tool.</div>
        </div>
      </template>
    </div>
  </div>
</template>
