<script setup>
import SelectField from "../../components/ui/SelectField.vue";
import { ref, computed, inject } from "vue";
import { assignRole } from "../../api/admin.js";
import { subjectRef } from "../../sections.js";
import { ACCESS_CTX } from "./useAccessControl.js";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const ctx = inject(ACCESS_CTX);
const {
  loading, derivedGroups, skills, skillBundles,
  userPrincipals, userName, agentName, bundleName,
  doAssign, doRevoke, mutating,
  load, selectedGroup,
} = ctx;

// ── tab-local state ───────────────────────────────────────────────────────────

const GROUP_NAME_RE        = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const search               = ref("");
const bulkMemberSelected   = ref(new Set());
const bulkMemberError      = ref("");
const bulkSkillSelected    = ref(new Set());
const bulkSkillError       = ref("");

const memberDropSearch     = ref("");
const newGroupNameGrp      = ref("");
const showNewGroupGrp      = ref(false);
const newGroupNameGrpError = ref("");
const skillDropSearch      = ref("");
const bundleDropSearch     = ref("");

// ── filtered group list ───────────────────────────────────────────────────────

const filteredGroups = computed(() => {
  const q = search.value.toLowerCase();
  if (!q) return derivedGroups.value;
  return derivedGroups.value.filter((g) => g.name.toLowerCase().includes(q));
});

function selectGroup(g) {
  selectedGroup.value = g;
}

// ── member drop ───────────────────────────────────────────────────────────────

const memberDropOptions = computed(() => {
  const q = memberDropSearch.value.toLowerCase();
  const existing = new Set(selectedGroup.value?.members ?? []);
  return userPrincipals.value
    .filter((p) => !existing.has(p.id))
    .filter((p) => !q || userName(p.id).toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
});

async function addMemberToGroup(userRef) {
  if (!selectedGroup.value) return;
  await doAssign(userRef, "member", `group:${selectedGroup.value.name}`);
}

async function removeMemberFromGroup(userRef) {
  if (!selectedGroup.value) return;
  await doRevoke(userRef, "member", `group:${selectedGroup.value.name}`);
}

// ── skill drop ────────────────────────────────────────────────────────────────

const skillDropOptions = computed(() => {
  if (!selectedGroup.value) return [];
  const q = skillDropSearch.value.toLowerCase();
  const existing = new Set(selectedGroup.value.skills);
  return skills.value
    .filter((s) => !existing.has(s.toolId))
    .filter((s) => !q || s.toolId.toLowerCase().includes(q));
});

async function addSkillToGroup(toolId) {
  if (!selectedGroup.value) return;
  await doAssign(`group:${selectedGroup.value.name}#member`, "permitted_group", `skill:${toolId}`);
}

async function removeSkillFromGroup(toolId) {
  if (!selectedGroup.value) return;
  await doRevoke(`group:${selectedGroup.value.name}#member`, "permitted_group", `skill:${toolId}`);
}

// ── bundle drop ───────────────────────────────────────────────────────────────

const bundleDropOptions = computed(() => {
  if (!selectedGroup.value) return [];
  const q = bundleDropSearch.value.toLowerCase();
  const existing = new Set(selectedGroup.value.skillBundles ?? []);
  return skillBundles.value
    .filter((b) => !existing.has(b.id))
    .filter((b) => !q || (b.name ?? "").toLowerCase().includes(q) || b.id.toLowerCase().includes(q));
});

async function addBundleToGroup(bundleId) {
  if (!selectedGroup.value) return;
  await doAssign(`group:${selectedGroup.value.name}#member`, "can_use", `agentskill:${bundleId}`);
}

async function removeBundleFromGroup(bundleId) {
  if (!selectedGroup.value) return;
  await doRevoke(`group:${selectedGroup.value.name}#member`, "can_use", `agentskill:${bundleId}`);
}

// ── delegation toggle ─────────────────────────────────────────────────────────

async function setDelegatable(enabled) {
  if (!selectedGroup.value) return;
  const name = selectedGroup.value.name;
  const user = `group:${name}#member`;
  const object = `group:${name}`;
  if (enabled) {
    await doAssign(user, "delegatable", object);
  } else {
    await doRevoke(user, "delegatable", object);
  }
}

// ── manager drop ──────────────────────────────────────────────────────────────

const managerDropOptions = computed(() => {
  if (!selectedGroup.value) return [];
  const existing = new Set(selectedGroup.value.managers ?? []);
  return userPrincipals.value.filter((p) => !existing.has(p.id));
});

async function addManagerToGroup(userRef) {
  if (!selectedGroup.value) return;
  await doAssign(userRef, "manager", `group:${selectedGroup.value.name}`);
}

async function removeManagerFromGroup(userRef) {
  if (!selectedGroup.value) return;
  await doRevoke(userRef, "manager", `group:${selectedGroup.value.name}`);
}

// ── new-group form ────────────────────────────────────────────────────────────

function toggleNewGroupGrp() {
  showNewGroupGrp.value       = !showNewGroupGrp.value;
  newGroupNameGrp.value       = "";
  newGroupNameGrpError.value  = "";
}

async function createNewGroup() {
  newGroupNameGrpError.value = "";
  const n = newGroupNameGrp.value.trim();
  if (!GROUP_NAME_RE.test(n)) {
    newGroupNameGrpError.value = "Name must match ^[a-z0-9][a-z0-9._-]{0,63}$";
    return;
  }
  // Groups are materialized on first assignment (FGA has no empty groups).
  // Set a synthetic selectedGroup so the UI shows the member-add controls immediately.
  // Once the first member is assigned, load() reruns and the name-match lookup below
  // replaces this synthetic object with the real derived entry.
  showNewGroupGrp.value = false;
  // Reuse existing entry if the name already exists in the derived list
  const existing = derivedGroups.value.find((g) => g.name === n);
  if (!existing) {
    selectedGroup.value = { name: n, members: [], managers: [], skills: [], skillBundles: [], agentsUsable: [], delegatable: false };
  } else {
    selectedGroup.value = existing;
  }
}

// ── bulk add members ──────────────────────────────────────────────────────────

function toggleBulkMember(userRef) {
  const s = new Set(bulkMemberSelected.value);
  if (s.has(userRef)) s.delete(userRef); else s.add(userRef);
  bulkMemberSelected.value = s;
}

async function bulkAddMembers() {
  if (!selectedGroup.value || bulkMemberSelected.value.size === 0) return;
  const items = [...bulkMemberSelected.value];
  mutating.value = true;
  bulkMemberError.value = "";
  const failures = [];
  try {
    for (const uRef of items) {
      try {
        await assignRole({ user: subjectRef(uRef), relation: "member", object: `group:${selectedGroup.value.name}` });
      } catch (e) {
        failures.push(`${uRef.replace(/^user:/, "")}: ${e.message}`);
      }
    }
    const added = items.length - failures.length;
    bulkMemberSelected.value = new Set();
    if (failures.length) {
      bulkMemberError.value = `${added} added, ${failures.length} failed: ${failures.join("; ")}`;
    } else {
      toast("ok", `${added} member${added !== 1 ? "s" : ""} added.`);
    }
    await load();
    const refreshed = derivedGroups.value.find((g) => g.name === selectedGroup.value?.name);
    if (refreshed) selectedGroup.value = refreshed;
  } finally {
    mutating.value = false;
  }
}

// ── bulk add skills ───────────────────────────────────────────────────────────

function toggleBulkSkill(toolId) {
  const s = new Set(bulkSkillSelected.value);
  if (s.has(toolId)) s.delete(toolId); else s.add(toolId);
  bulkSkillSelected.value = s;
}

async function bulkAddSkills() {
  if (!selectedGroup.value || bulkSkillSelected.value.size === 0) return;
  const items = [...bulkSkillSelected.value];
  mutating.value = true;
  bulkSkillError.value = "";
  const failures = [];
  try {
    for (const toolId of items) {
      try {
        await assignRole({
          user: subjectRef(`group:${selectedGroup.value.name}#member`),
          relation: "permitted_group",
          object: `skill:${toolId}`,
        });
      } catch (e) {
        failures.push(`${toolId}: ${e.message}`);
      }
    }
    const added = items.length - failures.length;
    bulkSkillSelected.value = new Set();
    if (failures.length) {
      bulkSkillError.value = `${added} added, ${failures.length} failed: ${failures.join("; ")}`;
    } else {
      toast("ok", `${added} tool${added !== 1 ? "s" : ""} granted.`);
    }
    await load();
    const refreshed = derivedGroups.value.find((g) => g.name === selectedGroup.value?.name);
    if (refreshed) selectedGroup.value = refreshed;
  } finally {
    mutating.value = false;
  }
}
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]" data-testid="pane-Groups">
    <div
      class="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-lg border border-default p-2 lg:max-h-[70vh]"
    >
      <div class="flex flex-col gap-2">
        <UButton size="sm" data-testid="toggle-new-group-grp" @click="toggleNewGroupGrp">
          + New group
        </UButton>
        <UInput
          v-model="search"
          icon="i-lucide-search"
          class="w-full"
          placeholder="Search groups…"
          data-testid="group-search"
        />
      </div>
      <div v-if="showNewGroupGrp" class="flex flex-wrap items-center gap-2">
        <UInput
          v-model="newGroupNameGrp"
          class="w-full"
          placeholder="group-name"
          data-testid="new-group-name-grp"
          @keydown.enter="createNewGroup"
        />
        <UButton size="sm" :disabled="mutating" @click="createNewGroup">Create</UButton>
        <UButton color="neutral" variant="outline" size="sm" @click="toggleNewGroupGrp">Cancel</UButton>
        <span
          v-if="newGroupNameGrpError"
          class="w-full text-xs text-error"
          data-testid="new-group-name-grp-error"
          >{{ newGroupNameGrpError }}</span
        >
      </div>
      <div v-if="loading" class="px-2 py-4 text-sm text-muted">Loading…</div>
      <UButton
        v-for="g in filteredGroups"
        :key="g.name"
        color="neutral"
        :variant="selectedGroup?.name === g.name ? 'soft' : 'ghost'"
        :class="['w-full shrink-0 flex-col items-start gap-0', selectedGroup?.name === g.name && 'active']"
        :aria-pressed="selectedGroup?.name === g.name"
        :data-testid="`group-row-${g.name}`"
        @click="selectGroup(g)"
      >
        <span class="max-w-full truncate text-highlighted">{{ g.name }}</span>
        <span class="max-w-full truncate text-xs font-normal text-muted"
          >{{ g.members.length }} member{{ g.members.length !== 1 ? "s" : "" }}</span
        >
      </UButton>
      <div v-if="!loading && filteredGroups.length === 0" class="px-2 py-4 text-sm text-muted">
        No groups.
      </div>
    </div>
    <div class="min-w-0 rounded-lg border border-default" data-testid="group-detail-pane">
      <div v-if="!selectedGroup" class="p-8 text-center text-sm text-muted">
        Select a group to view details.
      </div>
      <template v-else>
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-base font-semibold text-highlighted">group:{{ selectedGroup.name }}</div>
          <div class="text-xs text-muted">
            FGA has no empty groups — a group materializes on its first assignment.
          </div>
        </div>
        <!-- Delegation toggle -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Delegation group</div>
          <USwitch
            label="Members may delegate tasks to each other."
            :model-value="selectedGroup.delegatable"
            :disabled="mutating"
            data-testid="delegation-toggle"
            aria-label="Delegation group"
            @update:model-value="setDelegatable"
          />
        </div>
        <!-- Members -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Members</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge
              v-for="ref in selectedGroup.members"
              :key="ref"
              variant="outline"
              size="md"
              class="gap-1"
              :data-testid="`group-member-${ref}`"
            >
              {{ userName(ref) }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Remove member"
                :disabled="mutating"
                @click="removeMemberFromGroup(ref)"
                title="Remove member"
                :data-testid="`group-remove-member-${ref}`"
              ></UButton>
            </UBadge>
            <span v-if="selectedGroup.members.length === 0" class="text-sm text-dimmed">No members.</span>
          </div>
          <!-- Bulk add members (checkbox list) -->
          <div v-if="memberDropOptions.length > 0" class="flex flex-col gap-2">
            <div class="text-xs text-muted">Add members</div>
            <div
              class="bulk-checkbox-list flex max-h-52 flex-col gap-2 overflow-y-auto rounded-md border border-default p-3"
            >
              <USwitch
                v-for="p in memberDropOptions"
                :key="p.id"
                :label="p.displayName ?? p.email ?? p.id"
                :model-value="bulkMemberSelected.has(p.id)"
                :disabled="mutating"
                :data-testid="`bulk-member-cb-${p.id}`"
                :aria-label="p.displayName ?? p.email ?? p.id"
                @update:model-value="toggleBulkMember(p.id)"
              />
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <UButton
                size="sm"
                :disabled="mutating || bulkMemberSelected.size === 0"
                @click="bulkAddMembers"
                data-testid="bulk-add-members-btn"
              >
                Add selected ({{ bulkMemberSelected.size }})
              </UButton>
            </div>
            <div v-if="bulkMemberError" class="w-full text-xs text-error">{{ bulkMemberError }}</div>
          </div>
          <div v-else class="flex flex-wrap items-center gap-2">
            <SelectField
              :disabled="mutating"
              model-value=""
              @update:model-value="addMemberToGroup"
              data-testid="add-member-select"
              placeholder="Add member…"
              searchable
              :items="
                memberDropOptions.map((p) => ({
                  label: p.displayName ?? p.email ?? p.id,
                  value: p.id,
                  testid: `group-add-member-${p.id}`,
                }))
              "
              class="w-full sm:w-72"
            />
          </div>
        </div>
        <!-- Managers -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Managers</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge
              v-for="ref in selectedGroup.managers"
              :key="ref"
              color="primary"
              variant="outline"
              size="md"
              class="gap-1"
            >
              {{ userName(ref) }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Remove manager"
                :disabled="mutating"
                @click="removeManagerFromGroup(ref)"
                title="Remove manager"
              ></UButton>
            </UBadge>
            <span v-if="selectedGroup.managers.length === 0" class="text-sm text-dimmed">No managers.</span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <SelectField
              :disabled="mutating"
              model-value=""
              @update:model-value="addManagerToGroup"
              data-testid="add-manager-select"
              placeholder="Add manager…"
              searchable
              :items="
                managerDropOptions.map((p) => ({
                  label: p.displayName ?? p.email ?? p.id,
                  value: p.id,
                  testid: `group-manager-opt-${p.id}`,
                }))
              "
              class="w-full sm:w-72"
            />
          </div>
        </div>
        <!-- Tools granted -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Tools Granted</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge
              v-for="sid in selectedGroup.skills"
              :key="sid"
              color="info"
              variant="outline"
              size="md"
              class="gap-1"
            >
              {{ sid }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Revoke tool"
                :disabled="mutating"
                @click="removeSkillFromGroup(sid)"
                title="Revoke tool"
              ></UButton>
            </UBadge>
            <span v-if="selectedGroup.skills.length === 0" class="text-sm text-dimmed">No tools.</span>
          </div>
          <!-- Bulk add tools (checkbox list) -->
          <div v-if="skillDropOptions.length > 0" class="flex flex-col gap-2">
            <div class="text-xs text-muted">Grant tools</div>
            <div
              class="bulk-checkbox-list flex max-h-52 flex-col gap-2 overflow-y-auto rounded-md border border-default p-3"
            >
              <USwitch
                v-for="sk in skillDropOptions"
                :key="sk.toolId"
                :model-value="bulkSkillSelected.has(sk.toolId)"
                :disabled="mutating"
                :data-testid="`bulk-skill-cb-${sk.toolId}`"
                :aria-label="sk.toolId"
                @update:model-value="toggleBulkSkill(sk.toolId)"
              >
                <template #label>
                  {{ sk.toolId }}
                  <UBadge v-if="sk.scope">{{ sk.scope }}</UBadge>
                </template>
              </USwitch>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <UButton
                size="sm"
                :disabled="mutating || bulkSkillSelected.size === 0"
                @click="bulkAddSkills"
                data-testid="bulk-add-skills-btn"
              >
                Grant selected ({{ bulkSkillSelected.size }})
              </UButton>
            </div>
            <div v-if="bulkSkillError" class="w-full text-xs text-error">{{ bulkSkillError }}</div>
          </div>
          <div v-else class="flex flex-wrap items-center gap-2">
            <SelectField
              :disabled="mutating"
              model-value=""
              @update:model-value="addSkillToGroup"
              data-testid="add-skill-select"
              placeholder="Grant tool…"
              searchable
              :items="
                skillDropOptions.map((sk) => ({
                  label: `${sk.toolId}${sk.scope ? ` (${sk.scope})` : ''}`,
                  value: sk.toolId,
                  testid: `group-skill-opt-${sk.toolId}`,
                }))
              "
              class="w-full sm:w-72"
            />
          </div>
        </div>
        <!-- Skills granted (bundles) -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Skills Granted</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge
              v-for="bid in selectedGroup.skillBundles ?? []"
              :key="bid"
              color="info"
              variant="outline"
              size="md"
              class="gap-1"
              :title="bid"
            >
              {{ bundleName(bid) }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Revoke skill"
                :disabled="mutating"
                @click="removeBundleFromGroup(bid)"
                title="Revoke skill"
              ></UButton>
            </UBadge>
            <span v-if="(selectedGroup.skillBundles ?? []).length === 0" class="text-sm text-dimmed"
              >No skills.</span
            >
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <SelectField
              :disabled="mutating"
              model-value=""
              @update:model-value="addBundleToGroup"
              data-testid="add-bundle-select"
              placeholder="Grant skill…"
              searchable
              :items="
                bundleDropOptions.map((b) => ({
                  label: b.name ?? b.id,
                  value: b.id,
                  testid: `group-bundle-opt-${b.id}`,
                }))
              "
              class="w-full sm:w-72"
            />
          </div>
        </div>
        <!-- Agents usable by this group -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Agents usable</div>
          <div v-for="ref in selectedGroup.agentsUsable" :key="ref" class="text-sm">{{ agentName(ref) }}</div>
          <div v-if="selectedGroup.agentsUsable.length === 0" class="text-sm text-dimmed">None.</div>
        </div>
      </template>
    </div>
  </div>
</template>
