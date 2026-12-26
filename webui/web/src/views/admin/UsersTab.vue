<script setup>
import DataTable from "../../components/ui/DataTable.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref, computed, inject } from "vue";
import { deriveUser, effectiveSkills, effectiveSkillBundles } from "./access-derive.js";
import { assignRole, revokeRole } from "../../api/admin.js";
import { subjectRef } from "../../sections.js";
import { ACCESS_CTX } from "./useAccessControl.js";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const ctx = inject(ACCESS_CTX);
const {
  loading, tuples, principals, derivedGroups, tRef,
  userPrincipals, userName, agentName, bundleName,
  doAssign, doRevoke, mutating, mutError,
  selectedUser,
} = ctx;

// ── tab-local state ───────────────────────────────────────────────────────────

const search = ref("");

const filteredUsers = computed(() => {
  const q = search.value.toLowerCase();
  if (!q) return userPrincipals.value;
  return userPrincipals.value.filter((p) => {
    const dn = (p.displayName ?? "").toLowerCase();
    const em = (p.email ?? "").toLowerCase();
    const id = (p.id ?? "").toLowerCase();
    return dn.includes(q) || em.includes(q) || id.includes(q);
  });
});

function selectUser(p) {
  selectedUser.value = p;
}

const selUserData = computed(() => {
  if (!selectedUser.value) return null;
  return deriveUser(selectedUser.value.id, tuples.value);
});

const selUserSkills = computed(() => {
  if (!selectedUser.value) return [];
  return effectiveSkills(selectedUser.value.id, tuples.value);
});

const selUserBundles = computed(() => {
  if (!selectedUser.value) return [];
  return effectiveSkillBundles(selectedUser.value.id, tuples.value);
});

// ── add-to-group ──────────────────────────────────────────────────────────────

const GROUP_NAME_RE     = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const groupDropSearch   = ref("");
const newGroupName      = ref("");
const showNewGroupInput = ref(false);
const newGroupNameError = ref("");

const groupDropOptions = computed(() => {
  const q = groupDropSearch.value.toLowerCase();
  const opts = derivedGroups.value
    .filter((g) => !g.members.includes(selectedUser.value?.id))
    .filter((g) => !q || g.name.includes(q));
  return opts;
});

function toggleNewGroupInput() {
  showNewGroupInput.value = !showNewGroupInput.value;
  newGroupName.value      = "";
  newGroupNameError.value = "";
}

async function addUserToGroup(groupNameVal) {
  if (!selectedUser.value) return;
  await doAssign(selectedUser.value.id, "member", `group:${groupNameVal}`);
}

async function createGroupAndAdd() {
  newGroupNameError.value = "";
  const n = newGroupName.value.trim();
  if (!GROUP_NAME_RE.test(n)) {
    newGroupNameError.value = "Name must match ^[a-z0-9][a-z0-9._-]{0,63}$";
    return;
  }
  showNewGroupInput.value = false;
  newGroupName.value      = "";
  await addUserToGroup(n);
}

async function removeUserFromGroup(groupNameVal) {
  if (!selectedUser.value) return;
  await doRevoke(selectedUser.value.id, "member", `group:${groupNameVal}`);
}

// ── tenant role ───────────────────────────────────────────────────────────────

const tenantRoleLoading = ref(false);

async function setTenantRole(relation) {
  if (!selectedUser.value || !tRef.value) return;
  tenantRoleLoading.value = true;
  const other = relation === "admin" ? "member" : "admin";
  const existing = selUserData.value?.tenantRoles ?? [];
  try {
    for (const r of existing) {
      if (r.relation === other || r.relation === relation) {
        await revokeRole({ user: subjectRef(selectedUser.value.id), relation: r.relation, object: tRef.value });
      }
    }
    await assignRole({ user: subjectRef(selectedUser.value.id), relation, object: tRef.value });
    toast("ok", `Tenant role set to ${relation}.`);
    await ctx.load();
    const refreshed = principals.value.find((p) => p.id === selectedUser.value?.id);
    if (refreshed) selectedUser.value = refreshed;
  } catch (e) {
    mutError.value = e.message;
  } finally {
    tenantRoleLoading.value = false;
  }
}

async function removeTenantRole(relation) {
  if (!selectedUser.value || !tRef.value) return;
  await doRevoke(selectedUser.value.id, relation, tRef.value);
}

// ── direct skill revoke ───────────────────────────────────────────────────────

async function revokeDirectSkill(skillIdVal) {
  if (!selectedUser.value) return;
  await doRevoke(selectedUser.value.id, "permitted_group", `skill:${skillIdVal}`);
}

const TOOL_COLS = [
  { key: "skillId", label: "Tool" },
  { key: "provenance", label: "Provenance" },
  { key: "_actions", label: "" },
];
const BUNDLE_COLS = [
  { key: "bundle", label: "Skill" },
  { key: "provenance", label: "Provenance" },
];
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]" data-testid="pane-Users">
    <div
      class="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-lg border border-default p-2 lg:max-h-[70vh]"
    >
      <UInput
        v-model="search"
        icon="i-lucide-search"
        class="w-full"
        placeholder="Search users…"
        data-testid="user-search"
      />
      <div v-if="loading" class="px-2 py-4 text-sm text-muted">Loading…</div>
      <UButton
        v-for="p in filteredUsers"
        :key="p.id"
        color="neutral"
        :variant="selectedUser?.id === p.id ? 'soft' : 'ghost'"
        :class="['w-full shrink-0 flex-col items-start gap-0', selectedUser?.id === p.id && 'active']"
        :aria-pressed="selectedUser?.id === p.id"
        :data-testid="`user-row-${p.id}`"
        @click="selectUser(p)"
      >
        <span class="max-w-full truncate text-highlighted">{{
          p.displayName ?? p.email ?? p.id.replace(/^user:/, "")
        }}</span>
        <span class="max-w-full truncate text-xs font-normal text-muted">{{ p.email }}</span>
      </UButton>
      <div v-if="!loading && filteredUsers.length === 0" class="px-2 py-4 text-sm text-muted">No users.</div>
    </div>
    <div class="min-w-0 rounded-lg border border-default" data-testid="user-detail-pane">
      <div v-if="!selectedUser" class="p-8 text-center text-sm text-muted">
        Select a user to view details.
      </div>
      <template v-else>
        <!-- Identity header -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-base font-semibold text-highlighted">
            {{ selectedUser.displayName ?? selectedUser.email ?? selectedUser.id }}
          </div>
          <div class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
            <span v-if="selectedUser.email">{{ selectedUser.email }}</span>
            <span class="font-mono text-xs break-all" :title="selectedUser.id">{{ selectedUser.id }}</span>
          </div>
        </div>
        <!-- Groups -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Groups</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge
              v-for="gname in selUserData?.groups ?? []"
              :key="gname"
              variant="outline"
              size="md"
              class="gap-1"
              :data-testid="`user-group-chip-${gname}`"
            >
              {{ gname }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Remove from group"
                :disabled="mutating"
                @click="removeUserFromGroup(gname)"
                title="Remove from group"
                :data-testid="`user-remove-group-${gname}`"
              ></UButton>
            </UBadge>
            <span v-if="(selUserData?.groups ?? []).length === 0" class="text-sm text-dimmed"
              >No groups.</span
            >
          </div>
          <!-- Add to group -->
          <div class="flex flex-wrap items-center gap-2">
            <SelectField
              :disabled="mutating"
              model-value=""
              @update:model-value="addUserToGroup"
              data-testid="add-to-group-select"
              placeholder="Add to group…"
              searchable
              :items="
                groupDropOptions.map((g) => ({
                  label: g.name,
                  value: g.name,
                  testid: `add-to-group-opt-${g.name}`,
                }))
              "
              class="w-full sm:w-72"
            />
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              data-testid="toggle-new-group-input"
              @click="toggleNewGroupInput"
            >
              + New group
            </UButton>
          </div>
          <div v-if="showNewGroupInput" class="flex flex-wrap items-center gap-2">
            <UInput
              v-model="newGroupName"
              class="w-full"
              placeholder="new-group-name"
              data-testid="new-group-name-input"
              @keydown.enter="createGroupAndAdd"
            />
            <UButton size="sm" :disabled="mutating" @click="createGroupAndAdd">Create &amp; Add</UButton>
            <UButton color="neutral" variant="outline" size="sm" @click="toggleNewGroupInput">
              Cancel
            </UButton>
            <span
              v-if="newGroupNameError"
              class="w-full text-xs text-error"
              data-testid="new-group-name-error"
              >{{ newGroupNameError }}</span
            >
          </div>
        </div>
        <!-- Tenant role -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">
            Tenant role
            <span v-if="!tRef" class="text-xs text-muted">(no tenant tuple — controls disabled)</span>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge
              v-for="tr in selUserData?.tenantRoles ?? []"
              :key="tr.relation + tr.object"
              color="primary"
              variant="outline"
              size="md"
              class="gap-1"
            >
              {{ tr.relation }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Revoke"
                :disabled="mutating || !tRef"
                @click="removeTenantRole(tr.relation)"
                title="Revoke"
              ></UButton>
            </UBadge>
            <span v-if="(selUserData?.tenantRoles ?? []).length === 0" class="text-sm text-dimmed"
              >No tenant role.</span
            >
          </div>
          <div v-if="tRef" class="flex flex-wrap items-center gap-2">
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="mutating || tenantRoleLoading"
              data-testid="set-role-member"
              @click="setTenantRole('member')"
            >
              Set member
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="mutating || tenantRoleLoading"
              data-testid="set-role-admin"
              @click="setTenantRole('admin')"
            >
              Set admin
            </UButton>
          </div>
        </div>
        <!-- Effective tools -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Effective Tools</div>
          <DataTable v-if="selUserSkills.length > 0" :columns="TOOL_COLS" :rows="selUserSkills">
            <template #skillId="{ row }">
              <span class="font-mono text-xs wrap-break-word">{{ row.skillId }}</span>
            </template>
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
            <template #_actions="{ row }">
              <div class="flex justify-end">
                <UButton
                  v-if="row.provenance.some((p) => p.kind === 'direct')"
                  color="error"
                  variant="soft"
                  size="sm"
                  :disabled="mutating"
                  :data-testid="`revoke-direct-skill-${row.skillId}`"
                  label="Revoke"
                  @click="revokeDirectSkill(row.skillId)"
                />
              </div>
            </template>
          </DataTable>
          <div v-else class="text-sm text-dimmed">No tools.</div>
        </div>
        <!-- Assigned skills (bundles) -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Assigned Skills</div>
          <DataTable v-if="selUserBundles.length > 0" :columns="BUNDLE_COLS" :rows="selUserBundles">
            <template #bundle="{ row }">{{ bundleName(row.bundleId) }}</template>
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
          <div v-else class="text-sm text-dimmed">No skills.</div>
        </div>
        <!-- Agents -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Agents</div>
          <div class="grid gap-4 sm:grid-cols-2">
            <div class="flex flex-col gap-1">
              <div class="text-xs text-muted">Owned Agents</div>
              <div v-for="ref in selUserData?.agentsOwned ?? []" :key="ref" class="text-sm">
                {{ agentName(ref) }}
              </div>
              <div v-if="(selUserData?.agentsOwned ?? []).length === 0" class="text-sm text-dimmed">
                None.
              </div>
            </div>
            <div class="flex flex-col gap-1">
              <div class="text-xs text-muted">Assigned Agents</div>
              <div v-for="ref in selUserData?.agentsUsable ?? []" :key="ref" class="text-sm">
                {{ agentName(ref) }}
              </div>
              <div v-if="(selUserData?.agentsUsable ?? []).length === 0" class="text-sm text-dimmed">
                None.
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
