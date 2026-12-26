<script setup>
import SelectField from "../../components/ui/SelectField.vue";
import { ref, computed, inject } from "vue";
import { deriveAgent } from "./access-derive.js";
import { ACCESS_CTX } from "./useAccessControl.js";

const ctx = inject(ACCESS_CTX);
const {
  loading, tuples, agents, mcpConnections,
  userPrincipals, derivedGroups,
  userName, mutating,
  doAssign, doRevoke,
  selectedAgent,
} = ctx;

// ── tab-local state ───────────────────────────────────────────────────────────

const agentSearch = ref("");

// ── filtered list ─────────────────────────────────────────────────────────────

const filteredAgents = computed(() => {
  const q = agentSearch.value.toLowerCase();
  if (!q) return agents.value;
  return agents.value.filter(
    (a) => a.name?.toLowerCase().includes(q) || a.id?.toLowerCase().includes(q),
  );
});

function selectAgent(a) {
  selectedAgent.value = a;
}

const selAgentData = computed(() => {
  if (!selectedAgent.value) return null;
  return deriveAgent(`agent:${selectedAgent.value.id}`, tuples.value);
});

// ── owners (AG-04): add and remove users and groups; never the last one ──────

const agentOwnerDropSearch = ref("");

const agentOwners = computed(() => selAgentData.value?.owners ?? []);

const agentOwnerOptions = computed(() => {
  const q = agentOwnerDropSearch.value.toLowerCase();
  const existing = new Set(agentOwners.value);
  // An owner is a named principal: the broker refuses the wildcard user:*.
  const users = userPrincipals.value
    .filter((p) => p.id !== "user:*" && !existing.has(p.id))
    .filter((p) => !q || userName(p.id).toLowerCase().includes(q) || p.id.toLowerCase().includes(q))
    .map((p) => ({ ref: p.id, label: userName(p.id) }));
  const groups = derivedGroups.value
    .filter((g) => !existing.has(`group:${g.name}#member`))
    .filter((g) => !q || g.name.toLowerCase().includes(q))
    .map((g) => ({ ref: `group:${g.name}#member`, label: `group:${g.name}` }));
  return [...users, ...groups].sort((a, b) => a.label < b.label ? -1 : 1);
});

function ownerRelation(subj) {
  return subj.startsWith("group:") ? "owner_group" : "owner_user";
}

async function addAgentOwner(subj) {
  if (!selectedAgent.value) return;
  await doAssign(subj, ownerRelation(subj), `agent:${selectedAgent.value.id}`);
}

async function removeAgentOwner(subj) {
  // The broker refuses removing the last owner too; this only saves the round trip.
  if (!selectedAgent.value || agentOwners.value.length <= 1) return;
  await doRevoke(subj, ownerRelation(subj), `agent:${selectedAgent.value.id}`);
}

// ── usable_by: combined user+group dropdown ───────────────────────────────────

const agentUsableDropSearch = ref("");

const agentUsableDropOptions = computed(() => {
  if (!selectedAgent.value) return [];
  const q = agentUsableDropSearch.value.toLowerCase();
  const existing = new Set(selAgentData.value?.usableBy ?? []);
  // Users
  const users = userPrincipals.value
    .filter((p) => !existing.has(p.id))
    .filter((p) => !q || userName(p.id).toLowerCase().includes(q) || p.id.toLowerCase().includes(q))
    .map((p) => ({ ref: p.id, label: userName(p.id), kind: "user" }));
  // Groups (member-set refs)
  const groups = derivedGroups.value
    .filter((g) => !existing.has(`group:${g.name}#member`))
    .filter((g) => !q || g.name.toLowerCase().includes(q))
    .map((g) => ({ ref: `group:${g.name}#member`, label: `group:${g.name}`, kind: "group" }));
  return [...users, ...groups].sort((a, b) => a.label < b.label ? -1 : 1);
});

async function addAgentUsableBy(subjectRefVal) {
  if (!selectedAgent.value) return;
  await doAssign(subjectRefVal, "usable_by", `agent:${selectedAgent.value.id}`);
}

async function removeAgentUsableBy(subjectRefVal) {
  if (!selectedAgent.value) return;
  await doRevoke(subjectRefVal, "usable_by", `agent:${selectedAgent.value.id}`);
}

// ── MCP connectors permitted ──────────────────────────────────────────────────

const agentMcpDropSearch = ref("");

const agentMcpDropOptions = computed(() => {
  if (!selectedAgent.value) return [];
  const q = agentMcpDropSearch.value.toLowerCase();
  const existing = new Set(selAgentData.value?.mcpConnectors ?? []);
  return mcpConnections.value
    .filter((c) => !existing.has(c.id ?? c.name))
    .filter((c) => !q || (c.name ?? c.id ?? "").toLowerCase().includes(q))
    .map((c) => ({ id: c.id ?? c.name, label: c.name ?? c.id }));
});

async function addAgentMcp(connId) {
  if (!selectedAgent.value) return;
  await doAssign(`agent:${selectedAgent.value.id}`, "permitted_agent", `mcp_connector:${connId}`);
}

async function removeAgentMcp(connId) {
  if (!selectedAgent.value) return;
  await doRevoke(`agent:${selectedAgent.value.id}`, "permitted_agent", `mcp_connector:${connId}`);
}
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]" data-testid="pane-Agents">
    <div
      class="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-lg border border-default p-2 lg:max-h-[70vh]"
    >
      <UInput
        v-model="agentSearch"
        icon="i-lucide-search"
        class="w-full"
        placeholder="Search agents…"
        data-testid="agent-search"
      />
      <div v-if="loading" class="px-2 py-4 text-sm text-muted">Loading…</div>
      <UButton
        v-for="a in filteredAgents"
        :key="a.id"
        color="neutral"
        :variant="selectedAgent?.id === a.id ? 'soft' : 'ghost'"
        :class="['w-full shrink-0 flex-col items-start gap-0', selectedAgent?.id === a.id && 'active']"
        :aria-pressed="selectedAgent?.id === a.id"
        :data-testid="`agent-row-${a.id}`"
        @click="selectAgent(a)"
      >
        <span class="max-w-full truncate text-highlighted">
          {{ a.name ?? a.id }}
          <span
            v-if="a.orphaned"
            class="ms-1 text-xs text-warning"
            :data-testid="`agent-list-orphaned-${a.id}`"
            >orphaned</span
          >
        </span>
        <span class="max-w-full truncate text-xs font-normal text-muted font-mono break-all">{{ a.id }}</span>
      </UButton>
      <div v-if="!loading && filteredAgents.length === 0" class="px-2 py-4 text-sm text-muted">
        No agents.
      </div>
    </div>
    <div class="min-w-0 rounded-lg border border-default" data-testid="agent-detail-pane">
      <div v-if="!selectedAgent" class="p-8 text-center text-sm text-muted">
        Select an agent to view details.
      </div>
      <template v-else>
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-base font-semibold text-highlighted">
            {{ selectedAgent.name ?? selectedAgent.id }}
          </div>
          <div class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
            <span class="font-mono text-xs break-all" :title="selectedAgent.id">{{ selectedAgent.id }}</span>
          </div>
        </div>
        <!-- Owners (AG-04) -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Owners</div>
          <div class="flex flex-wrap items-center gap-1.5" data-testid="agent-owners">
            <UBadge
              v-for="subj in agentOwners"
              :key="subj"
              color="primary"
              variant="outline"
              size="md"
              class="gap-1"
              :title="subj"
              :data-testid="`agent-owner-${subj}`"
            >
              {{ subj.startsWith("user:") ? userName(subj) : subj.replace(/#member$/, "") }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Remove"
                :disabled="mutating || agentOwners.length <= 1"
                :title="agentOwners.length <= 1 ? 'An agent needs at least one owner' : 'Remove owner'"
                :data-testid="`agent-owner-remove-${subj}`"
                @click="removeAgentOwner(subj)"
              ></UButton>
            </UBadge>
            <span v-if="agentOwners.length === 0" class="text-sm text-dimmed" data-testid="agent-no-owner"
              >No owner assigned.</span
            >
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <SelectField
              :disabled="mutating"
              model-value=""
              @update:model-value="addAgentOwner"
              data-testid="agent-owner-select"
              placeholder="Add owner (user or group)…"
              searchable
              :items="
                agentOwnerOptions.map((opt) => ({
                  label: opt.label,
                  value: opt.ref,
                  testid: `agent-owner-opt-${opt.ref}`,
                }))
              "
              class="w-full sm:w-72"
            />
          </div>
        </div>
        <!-- usable_by -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">Usable by</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge
              v-for="subj in selAgentData?.usableBy ?? []"
              :key="subj"
              variant="outline"
              size="md"
              class="gap-1"
              :title="subj"
            >
              {{
                subj.startsWith("user:")
                  ? userName(subj)
                  : subj.replace(/^group:/, "").replace(/#member$/, "")
              }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Revoke"
                :disabled="mutating"
                @click="removeAgentUsableBy(subj)"
                title="Revoke"
              ></UButton>
            </UBadge>
            <span v-if="(selAgentData?.usableBy ?? []).length === 0" class="text-sm text-dimmed"
              >No subjects.</span
            >
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <SelectField
              :disabled="mutating"
              model-value=""
              @update:model-value="addAgentUsableBy"
              data-testid="agent-usable-select"
              placeholder="Add user or group…"
              searchable
              :items="
                agentUsableDropOptions.map((opt) => ({
                  label: opt.label,
                  value: opt.ref,
                  testid: `agent-usable-opt-${opt.ref}`,
                }))
              "
              class="w-full sm:w-72"
            />
          </div>
        </div>
        <!-- MCP connectors permitted -->
        <div class="flex flex-col gap-2.5 border-b border-default p-4 last:border-b-0">
          <div class="text-sm font-semibold text-highlighted">MCP connectors permitted</div>
          <div class="flex flex-wrap items-center gap-1.5">
            <UBadge
              v-for="connId in selAgentData?.mcpConnectors ?? []"
              :key="connId"
              variant="outline"
              size="md"
              class="gap-1"
            >
              {{ connId }}
              <UButton
                color="neutral"
                variant="link"
                size="xs"
                icon="i-lucide-x"
                class="-me-1 p-0"
                aria-label="Revoke"
                :disabled="mutating"
                @click="removeAgentMcp(connId)"
                title="Revoke"
              ></UButton>
            </UBadge>
            <span v-if="(selAgentData?.mcpConnectors ?? []).length === 0" class="text-sm text-dimmed"
              >No connectors.</span
            >
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <SelectField
              :disabled="mutating"
              model-value=""
              @update:model-value="addAgentMcp"
              data-testid="agent-mcp-select"
              placeholder="Add MCP connector…"
              searchable
              :items="
                agentMcpDropOptions.map((opt) => ({
                  label: opt.label,
                  value: opt.id,
                  testid: `agent-mcp-opt-${opt.id}`,
                }))
              "
              class="w-full sm:w-72"
            />
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
