<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref, computed, onMounted } from "vue";
import {
  listAssignments,
  assignRole,
  revokeRole,
  listMcpConnections,
  addMcpConnection,
  updateMcpConnection,
  deleteMcpConnection,
  listMcpServerTools,
  upsertSkill,
} from "../../api/admin.js";
import DataTable from "../../components/ui/DataTable.vue";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

const connections = ref([]);
const forbidden   = ref(false);
const loading     = ref(false);
const error       = ref("");

// form state — also used for editing (editId non-null = edit mode)
const editId      = ref(null);
const name        = ref("");
const url         = ref("");
const transport   = ref("streamable_http");
const authType    = ref("none");
const bearerToken = ref("");
// AG-09 oauth: optional pre-registered client (blank → client metadata
// document or dynamic registration), write-only secret, space-separated scopes.
const oauthClientId     = ref("");
const oauthClientSecret = ref("");
const oauthScopes       = ref("");

const AUTH_LABELS = { none: "none", bearer: "service (shared bearer)", oauth: "oauth (per user)" };

async function load() {
  loading.value   = true;
  error.value     = "";
  forbidden.value = false;
  try {
    const data = await listMcpConnections();
    if (data.forbidden) { forbidden.value = true; return; }
    connections.value = data.connections ?? [];
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function startEdit(conn) {
  editId.value      = conn.id;
  name.value        = conn.name;
  url.value         = conn.url;
  transport.value   = conn.transport;
  authType.value    = conn.authType;
  bearerToken.value = "";
  oauthClientId.value     = conn.oauthClientId ?? "";
  oauthClientSecret.value = "";
  oauthScopes.value       = (conn.oauthScopes ?? []).join(" ");
}

function cancelEdit() {
  editId.value      = null;
  name.value        = "";
  url.value         = "";
  transport.value   = "streamable_http";
  authType.value    = "none";
  bearerToken.value = "";
  oauthClientId.value     = "";
  oauthClientSecret.value = "";
  oauthScopes.value       = "";
}

// True while an add/save is in flight: OAuth discovery against a slow or
// unreachable host can take several seconds.
const submitting = ref(false);

async function submit() {
  if (submitting.value) return;
  if (!name.value.trim() || !url.value.trim()) {
    error.value = "name and URL are required";
    return;
  }
  error.value = "";
  const body = {
    name:      name.value.trim(),
    url:       url.value.trim(),
    transport: transport.value,
    authType:  authType.value,
  };
  // only include bearerToken when authType=bearer and admin typed a value
  if (authType.value === "bearer" && bearerToken.value) {
    body.bearerToken = bearerToken.value;
  }
  if (authType.value === "oauth") {
    body.oauthClientId = oauthClientId.value.trim();
    body.oauthScopes   = oauthScopes.value.split(/\s+/).filter(Boolean);
    if (oauthClientSecret.value) body.oauthClientSecret = oauthClientSecret.value;
  }
  submitting.value = true;
  try {
    if (editId.value) {
      const resp = await updateMcpConnection(editId.value, body);
      if (resp.forbidden) {
        error.value = resp.error || "You are not a tenant admin.";
        return;
      }
      toast("ok", "Connection saved.");
    } else {
      const resp = await addMcpConnection(body);
      if (resp.forbidden) {
        error.value = resp.error || "You are not a tenant admin.";
        return;
      }
      toast("ok", "Connection added.");
    }
    cancelEdit();
    await load();
  } catch (e) {
    error.value = e.message;
  } finally {
    submitting.value = false;
  }
}

async function remove(conn) {
  if (!confirm(`Delete the MCP connection "${conn.name}"? Agents lose its tools at once.`)) return;
  error.value = "";
  try {
    const resp = await deleteMcpConnection(conn.id);
    if (resp.forbidden) {
      error.value = resp.error || "You are not a tenant admin.";
      return;
    }
    toast("ok", "Connection deleted.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

// ── Access (AG-02) ───────────────────────────────────────────────────────────
// A human using an agent needs their own grant on the connector next to the
// agent's: a group (permitted_group) or a direct user grant (permitted_user).
// Agent grants (permitted_agent) are managed on the agent.
const accessConn  = ref(null);
const tuples      = ref([]);
const grantUser   = ref("");
const grantGroup  = ref("");

const accessGrants = computed(() => {
  if (!accessConn.value) return [];
  const obj = `mcp_connector:${accessConn.value.id}`;
  return tuples.value.filter((t) => t.object === obj &&
    ["permitted_agent", "permitted_group", "permitted_user"].includes(t.relation));
});

async function loadAccess() {
  const data = await listAssignments();
  tuples.value = data?.tuples ?? [];
}

async function openAccess(conn) {
  error.value = "";
  accessConn.value = accessConn.value?.id === conn.id ? null : conn;
  if (!accessConn.value) return;
  try { await loadAccess(); } catch (e) { error.value = e.message; }
}

async function mutateAccess(fn, tuple, msg) {
  error.value = "";
  try {
    await fn(tuple);
    toast("ok", msg);
    await loadAccess();
  } catch (e) {
    error.value = e.message;
  }
}

async function grant(relation) {
  const raw = (relation === "permitted_user" ? grantUser.value : grantGroup.value).trim();
  if (!raw) return;
  const user = relation === "permitted_user"
    ? `user:${raw.replace(/^user:/, "")}`
    : `group:${raw.replace(/^group:/, "").replace(/#member$/, "")}#member`;
  await mutateAccess(assignRole, { user, relation, object: `mcp_connector:${accessConn.value.id}` }, "Access granted.");
  if (relation === "permitted_user") grantUser.value = ""; else grantGroup.value = "";
}

function revokeGrant(t) {
  return mutateAccess(revokeRole, { user: t.user, relation: t.relation, object: t.object }, "Access revoked.");
}

// ── Tools (AG-08) ────────────────────────────────────────────────────────────
// Discovered tools route at the strictest class until an admin confirms one;
// the confirmed class is a tenant skill-overlay row (upsertSkill).
const EFFECT_CLASSES = [
  "read_only", "write_local", "write_external", "network_egress",
  "credential_access", "destructive", "infrastructure",
];
const toolsConn    = ref(null);
const tools        = ref([]);
const toolsLoading = ref(false);
const toolClass    = ref({}); // toolId → class chosen in the selector

async function loadTools() {
  toolsLoading.value = true;
  try {
    const data = await listMcpServerTools(toolsConn.value.id);
    tools.value = data.tools ?? [];
    toolClass.value = Object.fromEntries(tools.value.map((t) => [t.toolId, t.effectClass]));
  } catch (e) {
    error.value = e.message;
  } finally {
    toolsLoading.value = false;
  }
}

async function openTools(conn) {
  error.value = "";
  toolsConn.value = toolsConn.value?.id === conn.id ? null : conn;
  tools.value = [];
  if (toolsConn.value) await loadTools();
}

async function confirmTool(t) {
  error.value = "";
  try {
    await upsertSkill(t.toolId, { effectClass: toolClass.value[t.toolId], enabled: true });
    toast("ok", `${t.name}: ${toolClass.value[t.toolId]} confirmed.`);
    await loadTools();
  } catch (e) {
    error.value = e.message;
  }
}

const TABLE_COLS = [
  { key: "name",      label: "Name" },
  { key: "url",       label: "URL" },
  { key: "transport", label: "Transport" },
  { key: "authType",  label: "Auth" },
  { key: "_actions",  label: "",           width: "290px" },
];
</script>

<template>
  <PageShell title="MCP Connections" icon="i-lucide-server">
    <!-- not-an-admin empty-state -->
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
      <!-- Add / edit form -->
      <div class="flex flex-wrap items-center gap-2">
        <UInput v-model="name" placeholder="name" class="w-full sm:w-48" data-testid="conn-name" />
        <UInput v-model="url" placeholder="https://…" class="w-full sm:w-64" data-testid="conn-url" />
        <SelectField
          v-model="transport"
          data-testid="conn-transport"
          :items="[
            { label: 'streamable_http', value: 'streamable_http' },
            { label: 'sse', value: 'sse' },
          ]"
          class="w-full sm:w-56"
        />
        <SelectField
          v-model="authType"
          data-testid="conn-auth-type"
          :items="[...Object.entries(AUTH_LABELS).map(([v, label]) => ({ label: label, value: v }))]"
          class="w-full sm:w-56"
        />
        <UInput
          v-if="authType === 'bearer'"
          v-model="bearerToken"
          type="password"
          :placeholder="editId ? 'new token (leave blank to keep existing)' : 'bearer token'"
          class="w-full sm:w-64"
          data-testid="conn-bearer"
        />
        <template v-if="authType === 'oauth'">
          <UInput
            v-model="oauthClientId"
            placeholder="client id (blank: register automatically)"
            class="w-full sm:w-64"
            data-testid="conn-oauth-client-id"
          />
          <UInput
            v-model="oauthClientSecret"
            type="password"
            :placeholder="editId ? 'client secret (leave blank to keep)' : 'client secret (optional)'"
            class="w-full sm:w-64"
            data-testid="conn-oauth-client-secret"
          />
          <UInput
            v-model="oauthScopes"
            placeholder="scopes (blank: server default)"
            class="w-full sm:w-64"
            data-testid="conn-oauth-scopes"
          />
        </template>
        <UButton
          icon="i-lucide-plus"
          data-testid="add-conn-btn"
          :disabled="submitting"
          :aria-busy="submitting"
          @click="submit"
        >
          {{ submitting ? (editId ? "Saving…" : "Adding…") : editId ? "Save" : "Add" }}
        </UButton>
        <UButton color="neutral" variant="ghost" v-if="editId" @click="cancelEdit">Cancel</UButton>
      </div>
      <DataTable
        :columns="TABLE_COLS"
        :rows="connections"
        :loading="loading"
        empty-text="No MCP connections yet."
        :row-attrs="{ 'data-testid': 'conn-row' }"
      >
        <template #name="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ row.name }}</div>
        </template>
        <template #url="{ row }">
          <div class="font-mono text-xs wrap-break-word">{{ row.url }}</div>
        </template>
        <template #transport="{ row }">
          <UBadge>{{ row.transport }}</UBadge>
        </template>
        <template #authType="{ row }">
          <UBadge :data-testid="`auth-${row.id}`">
            {{ AUTH_LABELS[row.authType] ?? row.authType }}
          </UBadge>
          <span v-if="row.oauthIssuer" class="text-muted"> {{ row.oauthIssuer }}</span>
        </template>
        <template #_actions="{ row }">
          <div class="flex justify-end flex-wrap items-center gap-2">
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :data-testid="`access-${row.id}`"
              @click="openAccess(row)"
            >
              Access
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :data-testid="`tools-${row.id}`"
              @click="openTools(row)"
            >
              Tools
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :data-testid="`edit-${row.id}`"
              @click="startEdit(row)"
            >
              Edit
            </UButton>
            <UButton
              color="error"
              variant="soft"
              size="sm"
              icon="i-lucide-trash-2"
              :data-testid="`delete-${row.id}`"
              @click="remove(row)"
            >
              Delete
            </UButton>
          </div>
        </template>
      </DataTable>
      <section
        v-if="toolsConn"
        class="flex flex-col gap-3 p-4 rounded-lg border border-default bg-(--bg-elevated)"
        data-testid="conn-tools-panel"
      >
        <h2>Tools on {{ toolsConn.name }}</h2>
        <p class="text-muted">
          An unconfirmed tool runs as destructive: every call needs approval and step-up. Confirm the class
          each tool really has. Agents get tools one by one on the agent.
        </p>
        <p v-if="toolsLoading" class="text-muted">Loading tools…</p>
        <ul v-else class="flex flex-col gap-2 text-sm">
          <li v-for="t in tools" :key="t.toolId" data-testid="conn-tool-row">
            <span class="font-mono text-xs break-all">{{ t.name }}</span>
            <UBadge :data-testid="`tool-status-${t.name}`">
              {{ t.effectClassConfirmed ? "confirmed" : "unconfirmed" }}
            </UBadge>
            <span v-if="t.readOnlyHint" class="text-muted">server says read-only</span>
            <SelectField
              v-model="toolClass[t.toolId]"
              :data-testid="`tool-class-${t.name}`"
              :items="EFFECT_CLASSES.map((c) => ({ label: c, value: c }))"
              class="w-full sm:w-56"
            />
            <UButton :data-testid="`tool-confirm-${t.name}`" @click="confirmTool(t)">Confirm</UButton>
          </li>
          <li v-if="!tools.length" class="text-muted">No tools discovered.</li>
        </ul>
      </section>
      <section
        v-if="accessConn"
        class="flex flex-col gap-3 p-4 rounded-lg border border-default bg-(--bg-elevated)"
        data-testid="conn-access-panel"
      >
        <h2>Access to {{ accessConn.name }}</h2>
        <p class="text-muted">
          An agent reaches this server only if both it and the person it acts for are granted. Grant people
          here, directly or through a group; grant agents on the agent.
        </p>
        <ul class="flex flex-col gap-2 text-sm">
          <li v-for="t in accessGrants" :key="t.user + t.relation" data-testid="conn-grant-row">
            <UBadge>{{ t.relation }}</UBadge>
            <span class="font-mono text-xs break-all">{{ t.user }}</span>
            <UButton
              color="error"
              variant="soft"
              size="sm"
              v-if="t.relation !== 'permitted_agent'"
              :data-testid="`conn-grant-revoke-${t.user}`"
              @click="revokeGrant(t)"
            >
              Revoke
            </UButton>
          </li>
          <li v-if="!accessGrants.length" class="text-muted">No grants yet.</li>
        </ul>
        <div class="flex flex-wrap items-center gap-2">
          <UInput v-model="grantUser" placeholder="user email" data-testid="conn-grant-user-input" />
          <UButton data-testid="conn-grant-user-btn" @click="grant('permitted_user')">
            Grant user
          </UButton>
          <UInput v-model="grantGroup" placeholder="group name" data-testid="conn-grant-group-input" />
          <UButton data-testid="conn-grant-group-btn" @click="grant('permitted_group')">
            Grant group
          </UButton>
        </div>
      </section>
    </template>
  </PageShell>
</template>
