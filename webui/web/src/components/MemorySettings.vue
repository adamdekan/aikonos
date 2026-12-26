<script setup>
// Settings-modal Memory pane. Three scope tabs over one list→detail→actions flow.
//
// Authorization is the broker's: every route 403s a caller outside the matrix.
// `canManage` only decides whether to *offer* an action — the `manager` flag on
// a group is exactly what ListMemoryGroups returns it for — and a 403 that slips
// through anyway flips manageDenied so the buttons stop being offered.
import SelectField from "./ui/SelectField.vue";
import { computed, onMounted, ref, watch } from "vue";
import ErrorBanner from "./ui/ErrorBanner.vue";
import TabNav from "./ui/TabNav.vue";
import { useToast } from "./ui/useToast.js";
import { useUserStore } from "../store/user.js";
import { listAgents } from "../api/admin.js";
import {
  listMemoryGroups,
  listMemoryConcepts,
  getMemoryConcept,
  verifyMemoryConcept,
  deprecateMemoryConcept,
  deleteMemoryConcept,
} from "../api/memory.js";

const { push: toast } = useToast();
const userStore = useUserStore();

const scope   = ref("user");
const groups  = ref([]);
const agents  = ref([]);
const groupId = ref("");
const agentId = ref("");

const concepts  = ref([]);
const loading   = ref(false);
const loadError = ref("");
const forbidden = ref(false);

const selected     = ref(null); // { meta, body, contentSha256 }
const busy         = ref(false);
const manageDenied = ref(false);

function scopeArgs() {
  return {
    scope: scope.value,
    ...(scope.value === "group" ? { groupId: groupId.value } : {}),
    ...(scope.value === "agent" ? { agentId: agentId.value } : {}),
  };
}

// String key so the watcher fires on a real scope-instance change, not on every
// recomputation of an object literal.
const scopeKey = computed(() =>
  [scope.value, scope.value === "group" ? groupId.value : "", scope.value === "agent" ? agentId.value : ""].join("|"),
);

const activeGroup = computed(() => groups.value.find((g) => g.groupId === groupId.value));

const canManage = computed(() => {
  if (manageDenied.value) return false;
  if (scope.value === "group") return !!activeGroup.value?.manager || userStore.isAdmin;
  return true;
});

async function loadGroups() {
  try {
    const data = await listMemoryGroups();
    groups.value = data.groups ?? [];
    if (!groupId.value && groups.value.length > 0) groupId.value = groups.value[0].groupId;
  } catch {
    // Discovery only — a groups-listing failure hides the tab, it is not a
    // reason to blank the Personal pane the user came for.
    groups.value = [];
  }
}

async function loadAgents() {
  try {
    const data = await listAgents();
    agents.value = data.agents ?? [];
    if (!agentId.value && agents.value.length > 0) agentId.value = agents.value[0].id;
  } catch {
    agents.value = [];
  }
}

async function loadConcepts() {
  if (scope.value === "group" && !groupId.value) { concepts.value = []; return; }
  if (scope.value === "agent" && !agentId.value) { concepts.value = []; return; }

  loading.value   = true;
  loadError.value = "";
  forbidden.value = false;
  try {
    const data = await listMemoryConcepts(scopeArgs());
    if (data.forbidden) { forbidden.value = true; concepts.value = []; return; }
    concepts.value = data.concepts ?? [];
  } catch (e) {
    loadError.value = e.message;
    concepts.value  = [];
  } finally {
    loading.value = false;
  }
}

async function openConcept(id) {
  try {
    const data = await getMemoryConcept({ ...scopeArgs(), id });
    if (data.forbidden) { forbidden.value = true; return; }
    selected.value = { meta: data.meta ?? { id }, body: data.body ?? "", contentSha256: data.contentSha256 ?? "" };
  } catch (e) {
    toast("error", e.message);
  }
}

// One action wrapper: mutate, then re-read what the mutation changed.
async function runAction(apiFn, okMsg, { keepOpen }) {
  if (!selected.value || busy.value) return;
  const id = selected.value.meta.id;
  busy.value = true;
  try {
    const res = await apiFn({ ...scopeArgs(), id });
    if (res?.forbidden) {
      manageDenied.value = true;
      toast("error", res.error || "You are not permitted to manage this bundle.");
      return;
    }
    toast("ok", okMsg);
    if (keepOpen) await openConcept(id);
    else selected.value = null;
    await loadConcepts();
  } catch (e) {
    toast("error", e.message);
  } finally {
    busy.value = false;
  }
}

// G19: verify exactly the content shown; a concept changed since is refused.
const verify    = () => {
  const contentSha256 = selected.value?.contentSha256;
  return runAction((args) => verifyMemoryConcept({ ...args, contentSha256 }), "Concept verified.", { keepOpen: true });
};
const deprecate = () => runAction(deprecateMemoryConcept, "Concept deprecated.", { keepOpen: true });

function remove() {
  if (!selected.value) return;
  // Hard delete is the management-only escape hatch (OKF prefers deprecation).
  if (!window.confirm(`Delete memory concept "${selected.value.meta.id}"? This cannot be undone.`)) return;
  return runAction(deleteMemoryConcept, "Concept deleted.", { keepOpen: false });
}

const scopeTabs = computed(() => [
  { key: "user", label: "Personal" },
  ...(groups.value.length > 0 ? [{ key: "group", label: "Groups" }] : []),
  ...(userStore.isAdmin ? [{ key: "agent", label: "Agents" }] : []),
]);

function setScope(next) {
  scope.value = next;
}

watch(scopeKey, () => {
  selected.value     = null;
  manageDenied.value = false;
  loadConcepts();
});

onMounted(async () => {
  await loadGroups();
  if (userStore.isAdmin) await loadAgents();
  await loadConcepts();
});
</script>

<template>
  <div class="flex flex-col gap-3">
    <TabNav
      class="px-0"
      label="Memory scopes"
      testid-prefix="memory-scope-"
      :items="scopeTabs"
      :model-value="scope"
      @update:model-value="setScope"
    />
    <div v-if="scope === 'group'" class="flex flex-wrap items-center gap-2">
      <SelectField
        v-model="groupId"
        data-testid="memory-group-select"
        :items="groups.map((g) => ({ label: g.groupId, value: g.groupId }))"
        class="w-full sm:w-56"
      />
      <UBadge v-if="activeGroup?.manager" color="primary">manager</UBadge>
    </div>
    <div v-else-if="scope === 'agent'" class="flex flex-wrap items-center gap-2">
      <SelectField
        v-model="agentId"
        data-testid="memory-agent-select"
        :items="agents.map((a) => ({ label: a.name || a.id, value: a.id }))"
        class="w-full sm:w-56"
      />
    </div>
    <ErrorBanner v-if="loadError" :message="loadError">
      <template #action>
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          data-testid="memory-retry"
          @click="loadConcepts"
        >
          Retry
        </UButton>
      </template>
    </ErrorBanner>
    <p v-else-if="forbidden" class="text-xs text-muted" data-testid="memory-forbidden">
      You do not have access to this memory bundle.
    </p>
    <p v-else-if="loading" class="text-xs text-muted">Loading…</p>
    <p v-else-if="concepts.length === 0" class="text-xs text-muted">
      No memory concepts in this bundle yet. Agents write them with the memory tool.
    </p>
    <ul v-else class="flex flex-col gap-1">
      <li v-for="c in concepts" :key="c.id">
        <button
          type="button"
          class="memory-concept-row flex w-full flex-wrap items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-start text-sm hover:bg-elevated"
          :class="{
            'deprecated opacity-60': c.status === 'deprecated',
            'active bg-accented': selected?.meta?.id === c.id,
          }"
          data-testid="memory-concept-row"
          @click="openConcept(c.id)"
        >
          <span class="truncate">{{ c.title || c.id }}</span>
          <span class="flex flex-wrap gap-1">
            <UBadge>{{ c.type }}</UBadge>
            <UBadge>{{ c.status }}</UBadge>
            <UBadge>{{ c.trustTier }}</UBadge>
            <UBadge v-if="c.stale" color="warning">stale</UBadge>
          </span>
        </button>
      </li>
    </ul>
    <div
      v-if="selected"
      class="flex flex-col gap-3 p-4 rounded-lg border border-default bg-(--bg-elevated)"
      data-testid="memory-detail"
    >
      <dl class="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-sm [&>dt]:text-muted">
        <dt>id</dt>
        <dd class="font-mono text-xs break-all">{{ selected.meta.id }}</dd>
        <dt>type</dt>
        <dd>{{ selected.meta.type }}</dd>
        <dt>status</dt>
        <dd>{{ selected.meta.status }}</dd>
        <dt>trust</dt>
        <dd>{{ selected.meta.trustTier }}</dd>
        <dt v-if="selected.meta.description">description</dt>
        <dd v-if="selected.meta.description">{{ selected.meta.description }}</dd>
        <dt v-if="selected.meta.tags?.length">tags</dt>
        <dd v-if="selected.meta.tags?.length">{{ selected.meta.tags.join(", ") }}</dd>
        <dt v-if="selected.meta.staleAfter">stale after</dt>
        <dd v-if="selected.meta.staleAfter">{{ selected.meta.staleAfter }}</dd>
        <dt v-if="selected.meta.generatedBy">generated by</dt>
        <dd v-if="selected.meta.generatedBy" class="font-mono text-xs break-all">
          {{ selected.meta.generatedBy }}
        </dd>
      </dl>
      <pre
        class="max-h-72 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap"
        data-testid="memory-detail-body"
        >{{ selected.body }}</pre>
      <div v-if="canManage" class="flex flex-wrap gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          :disabled="busy"
          data-testid="memory-verify-btn"
          @click="verify"
        >
          Verify
        </UButton>
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          :disabled="busy"
          data-testid="memory-deprecate-btn"
          @click="deprecate"
        >
          Deprecate
        </UButton>
        <UButton
          color="error"
          variant="ghost"
          size="sm"
          :disabled="busy"
          data-testid="memory-delete-btn"
          @click="remove"
        >
          Delete
        </UButton>
      </div>
      <p v-else class="text-xs text-muted" data-testid="memory-manage-hint">
        Only a group manager or a tenant admin can verify, deprecate, or delete concepts in this bundle.
      </p>
    </div>
  </div>
</template>
