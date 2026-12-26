<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import SelectField from "../../components/ui/SelectField.vue";
import { ref, computed, nextTick, watch, onMounted } from "vue";
import {
  listAgents,
  createAgent,
  updateAgent,
  deleteAgent,
  assignRole,
  revokeRole,
  listMcpConnections,
  listMcpServerTools,
  mintAgentApiKey,
  listAgentApiKeys,
  revokeAgentApiKey,
  registerAgentPublicKey,
  listAgentPublicKeys,
  retireAgentPublicKey,
  revokeAgentSessions,
  setAgentStatus,
  exportAgentInventory,
  listLlmProviders,
  listSkills,
} from "../../api/admin.js";
import { getAgentSoul, setAgentSoul } from "../../api/agents.js";
import { subjectRef } from "../../sections.js";
import DataTable from "../../components/ui/DataTable.vue";
import Modal from "../../components/ui/Modal.vue";
import FormField from "../../components/ui/FormField.vue";
import { useToast } from "../../components/ui/useToast.js";
import FormSection from "./FormSection.vue";
import CheckList from "./CheckList.vue";
import ByteCounter from "./ByteCounter.vue";

const { push: toast } = useToast();

const agents           = ref([]);
const mcpOptions       = ref([]);
const providerOptions  = ref([]);
const skillOptions     = ref([]);
const forbidden        = ref(false);
const loading          = ref(false);
const error            = ref("");

// modal state — editId non-null = edit mode
const showModal            = ref(false);
const editId               = ref(null);
const fName                = ref("");
// "" = inherit the tenant default; otherwise "<providerId>::<modelId>".
const fModelPair           = ref("");
const fApproval            = ref("needs_approval");
const fSkills              = ref([]);
const fMcpServers          = ref([]);
// AG-08: attaching a connector grants no tool; fMcpTools lists each one.
const fMcpTools            = ref([]);
const mcpToolsByConn       = ref({}); // connector id → discovered tools
const fAllowedProviders    = ref([]);
const fSoul                = ref("");
const soulBytes            = computed(() => new Blob([fSoul.value]).size);
const fGatewayEnabled      = ref(false);
const fServiceAgent        = ref(false);
const formError            = ref("");
const nameError            = computed(() =>
  formError.value === "Name is required." ? formError.value : ""
);
const saving               = ref(false);

// assign-to state (per-agent inline)
const assignSubject = ref("");
const assignError   = ref("");

// API keys state (shown in edit modal for the open agent)
const apiKeys       = ref([]);
const keysLoading   = ref(false);
const keysError     = ref("");
const mintLabel     = ref("");
const mintTtlDays   = ref(90);   // AG-15: defaults to the tenant max from the key list
const keysMaxTtl    = ref(90);
const newRawKey     = ref("");   // shown once after minting; cleared on close

// Public keys state (AG-05: external agents sign client assertions)
const pubKeys       = ref([]);
const pubKeysError  = ref("");
const pubKeyText    = ref("");   // pasted PEM or JWK
const pubKeyKid     = ref("");   // optional; default is the JWK kid or thumbprint
const pubKeyTtlDays = ref(90);

// autofocus ref
function copyKey() {
  navigator.clipboard?.writeText(newRawKey.value);
}

const nameInputRef  = ref(null);
const STATUS_COLOR  = { active: "success", staged: "info", suspended: "warning", retired: "neutral" };

// section id 4 = AGENT_RELATION (mirrors sections.js id for agents)
const AGENT_RELATION = 4;

// Derived item lists for CheckList
const skillItems    = computed(() =>
  skillOptions.value.map(s => ({ id: s.toolId, label: s.displayName || s.toolId }))
);
const mcpItems      = computed(() =>
  mcpOptions.value.map(m => ({ id: m.id, label: m.name }))
);

// Model and provider are one choice, not two. The gateway reads an agent's
// preferred provider only inside the branch that also requires a model
// (llm/provider-fallback.ts), so a provider set on its own is inert, and a model
// binds only when the provider serving it lists that model. The provider is
// therefore a property of the chosen model rather than a separate decision, and
// every option carries the pair. Encoding the pair (rather than looking the
// provider up from the model id) is also what keeps the same model id offered by
// two providers unambiguous.
const MODEL_PAIR_SEP = "::";

function modelPair(providerId, modelId) {
  return `${providerId}${MODEL_PAIR_SEP}${modelId}`;
}

// Splits on the first separator only: provider ids are slugs, but model ids
// legitimately contain "/" and ":" (e.g. "anthropic/claude-sonnet-4.6").
function splitModelPair(pair) {
  const at = pair.indexOf(MODEL_PAIR_SEP);
  if (at < 0) return { providerId: "", modelId: "" };
  return { providerId: pair.slice(0, at), modelId: pair.slice(at + MODEL_PAIR_SEP.length) };
}

const modelGroups = computed(() =>
  providerOptions.value
    .filter(p => p.enabled !== false)
    .map(p => ({
      providerId: p.id,
      providerName: p.name || p.id,
      models: (p.models ?? [])
        .map(m => m.id)
        .filter(Boolean)
        .map(id => ({ id, pair: modelPair(p.id, id) })),
    }))
    .filter(g => g.models.length > 0)
);

// A stored pair no enabled provider offers — kept as a selectable option so
// opening the modal cannot silently blank an agent's existing configuration.
const orphanPair = computed(() => {
  const pair = fModelPair.value;
  if (!pair) return null;
  if (modelGroups.value.some(g => g.models.some(m => m.pair === pair))) return null;
  return { pair, ...splitModelPair(pair) };
});

// Grouped options for the model select; an agent may still hold a model that no
// provider offers any more.
const modelItems = computed(() => [
  [
    { label: "— inherit default —", value: "" },
    ...(orphanPair.value
      ? [{ label: `${orphanPair.value.modelId} (no longer offered)`, value: orphanPair.value.pair }]
      : []),
  ],
  ...modelGroups.value.map((g) => [
    { type: "label", label: g.providerName },
    ...g.models.map((m) => ({ label: m.id, value: m.pair })),
  ]),
]);

// With the provider carried by the selection, a model can no longer be paired
// with a provider that does not offer it. The only remaining way to hold an
// inert model is a stored one that has since disappeared from every provider.
const modelWarning = computed(() => {
  const orphan = orphanPair.value;
  if (!orphan) return "";
  return `No enabled provider offers ${orphan.modelId}, so it will be ignored until one does.`;
});

// A model stored without a provider predates this control. Bind it to a provider
// that actually offers it — tenant default first — so the pairing becomes
// explicit and takes effect; before, it worked only when the tenant default
// happened to list it, and was silently ignored otherwise.
function providerForStoredModel(modelId) {
  const owners = modelGroups.value.filter(g => g.models.some(m => m.id === modelId));
  if (owners.length === 0) return "";
  const dflt = providerOptions.value.find(p => p.isDefault ?? p.is_default);
  const onDefault = dflt && owners.find(g => g.providerId === dflt.id);
  return (onDefault ?? owners[0]).providerId;
}

async function load() {
  loading.value   = true;
  error.value     = "";
  forbidden.value = false;
  try {
    const [agData, mcpData, provData, skillData] = await Promise.all([
      listAgents(),
      listMcpConnections(),
      listLlmProviders().catch(() => ({ providers: [] })),
      listSkills().catch(() => ({ skills: [] })),
    ]);
    if (agData.forbidden) { forbidden.value = true; return; }
    agents.value          = agData.agents       ?? [];
    mcpOptions.value      = mcpData.connections ?? [];
    providerOptions.value = provData.providers  ?? [];
    skillOptions.value    = (skillData.skills ?? [])
      .filter(s => s.enabled !== false && !s.toolId.startsWith("mcp:"))
      .sort((a, b) => a.toolId.localeCompare(b.toolId))
      .map(s => ({ toolId: s.toolId, displayName: s.displayName }));
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

function openCreate() {
  editId.value             = null;
  fName.value              = "";
  fModelPair.value         = "";
  fApproval.value          = "needs_approval";
  fSkills.value            = [];
  fMcpServers.value        = [];
  fMcpTools.value          = [];
  fAllowedProviders.value  = [];
  fSoul.value              = "";
  fGatewayEnabled.value    = false;
  fServiceAgent.value      = false;
  formError.value          = "";
  assignSubject.value      = "";
  assignError.value        = "";
  apiKeys.value            = [];
  keysError.value          = "";
  mintLabel.value          = "";
  newRawKey.value          = "";
  showModal.value          = true;
}

async function openEdit(agent) {
  const targetId           = agent.id;
  editId.value             = targetId;
  fName.value              = agent.name;
  fApproval.value          = agent.approvalMode ?? agent.approval_mode ?? "needs_approval";
  fSkills.value            = [...(agent.skills ?? [])];
  fMcpServers.value        = [...(agent.mcpServers ?? agent.mcp_servers ?? [])];
  fMcpTools.value          = [...(agent.mcpTools ?? agent.mcp_tools ?? [])];
  fAllowedProviders.value  = [...(agent.allowedProviders ?? agent.allowed_providers ?? [])];
  {
    const storedModel    = agent.llmModel ?? agent.llm_model ?? "";
    const storedProvider = agent.preferredProvider ?? agent.preferred_provider ?? "";
    fModelPair.value = storedModel
      ? modelPair(storedProvider || providerForStoredModel(storedModel), storedModel)
      : "";
  }
  fSoul.value              = "";
  fGatewayEnabled.value    = agent.gatewayEnabled ?? agent.gateway_enabled ?? false;
  fServiceAgent.value      = agent.serviceAgent ?? agent.service_agent ?? false;
  formError.value          = "";
  assignSubject.value      = "";
  assignError.value        = "";
  apiKeys.value            = [];
  keysError.value          = "";
  mintLabel.value          = "";
  newRawKey.value          = "";
  pubKeys.value            = [];
  pubKeysError.value       = "";
  pubKeyText.value         = "";
  pubKeyKid.value          = "";
  showModal.value          = true;
  loadKeys(targetId);
  loadPubKeys(targetId);
  const r = await getAgentSoul(targetId);
  // guard: a newer openEdit call may have already set editId to a different agent
  if (editId.value !== targetId) return;
  fSoul.value = r.forbidden ? "" : (r.soul ?? "");
}

// Autofocus the name input when modal opens
watch(showModal, (val) => {
  if (val) nextTick(() => nameInputRef.value?.inputRef?.focus());
});

function closeModal() {
  showModal.value = false;
  newRawKey.value = "";
}

function toggleSkill(id) {
  const idx = fSkills.value.indexOf(id);
  if (idx >= 0) fSkills.value.splice(idx, 1);
  else fSkills.value.push(id);
}

function toggleMcp(id) {
  const idx = fMcpServers.value.indexOf(id);
  if (idx >= 0) {
    fMcpServers.value.splice(idx, 1);
    // A detached connector takes its tools with it.
    fMcpTools.value = fMcpTools.value.filter(t => !t.startsWith(`mcp:${id}:`));
  } else fMcpServers.value.push(id);
}

function toggleMcpTool(id) {
  const idx = fMcpTools.value.indexOf(id);
  if (idx >= 0) fMcpTools.value.splice(idx, 1);
  else fMcpTools.value.push(id);
}

// Discover the tools of every attached connector once per modal session.
watch(fMcpServers, async (ids) => {
  for (const id of ids) {
    if (mcpToolsByConn.value[id]) continue;
    mcpToolsByConn.value = { ...mcpToolsByConn.value, [id]: [] };
    try {
      const data = await listMcpServerTools(id);
      mcpToolsByConn.value = { ...mcpToolsByConn.value, [id]: data.tools ?? [] };
    } catch {
      // unreachable server: no tools offered; already-selected ids are kept
    }
  }
}, { deep: true });

function mcpConnName(id) {
  return mcpOptions.value.find(m => m.id === id)?.name ?? id;
}

function mcpToolItems(connId) {
  return (mcpToolsByConn.value[connId] ?? []).map(t => ({
    id: t.toolId,
    label: `${t.name} (${t.effectClassConfirmed ? t.effectClass : "unconfirmed"})`,
  }));
}

// Read-only preset: exactly the tools an admin confirmed as read_only.
function applyReadOnlyPreset(connId) {
  const prefix = `mcp:${connId}:`;
  const ro = (mcpToolsByConn.value[connId] ?? [])
    .filter(t => t.effectClassConfirmed && t.effectClass === "read_only")
    .map(t => t.toolId);
  fMcpTools.value = [...fMcpTools.value.filter(t => !t.startsWith(prefix)), ...ro];
}

async function loadKeys(agentId) {
  keysLoading.value = true;
  keysError.value   = "";
  try {
    const data     = await listAgentApiKeys(agentId);
    apiKeys.value  = data.keys ?? [];
    if (data.maxTtlDays) keysMaxTtl.value = mintTtlDays.value = data.maxTtlDays;
  } catch (e) {
    keysError.value = e.message;
  } finally {
    keysLoading.value = false;
  }
}

async function mintKey(agentId) {
  keysError.value = "";
  newRawKey.value = "";
  try {
    const data      = await mintAgentApiKey(agentId, mintLabel.value.trim(), Number(mintTtlDays.value));
    newRawKey.value = data.rawKey ?? "";
    mintLabel.value = "";
    toast("ok", "API key minted — copy it now.");
    await loadKeys(agentId);
  } catch (e) {
    keysError.value = `Could not mint the key: ${e.message}`;
  }
}

// keyExpiry labels a key's expiry; keys expiring within 7 days get a warning (AG-15).
const DAY_MS = 86400000;
function keyExpiry(key) {
  if (!key.expiresAt) return { text: "", warn: false };
  const at = new Date(key.expiresAt);
  const left = at.getTime() - Date.now();
  if (left <= 0) return { text: "Expired", warn: true };
  return { text: `Expires ${at.toLocaleDateString()}`, warn: left < 7 * DAY_MS };
}

function lastUsedText(key) {
  return key.lastUsedAt ? `Last used ${new Date(key.lastUsedAt).toLocaleString()}` : "Never used";
}

async function revokeKey(agentId, keyId) {
  if (!confirm("Revoke this API key? Clients using it are refused at once. This cannot be undone.")) return;
  keysError.value = "";
  newRawKey.value = "";
  try {
    await revokeAgentApiKey(agentId, keyId);
    toast("ok", "API key revoked.");
    await loadKeys(agentId);
  } catch (e) {
    keysError.value = e.message;
  }
}

async function loadPubKeys(agentId) {
  pubKeysError.value = "";
  try {
    const data    = await listAgentPublicKeys(agentId);
    pubKeys.value = data.keys ?? [];
    if (data.maxTtlDays) pubKeyTtlDays.value = data.maxTtlDays;
  } catch (e) {
    pubKeysError.value = e.message;
  }
}

async function registerPubKey(agentId) {
  pubKeysError.value = "";
  if (!pubKeyText.value.trim()) { pubKeysError.value = "Paste a PEM or JWK public key."; return; }
  try {
    await registerAgentPublicKey(agentId, pubKeyText.value.trim(), pubKeyKid.value.trim(), Number(pubKeyTtlDays.value));
    pubKeyText.value = "";
    pubKeyKid.value  = "";
    toast("ok", "Public key registered.");
    await loadPubKeys(agentId);
  } catch (e) {
    pubKeysError.value = `Could not register the key: ${e.message}`;
  }
}

async function retirePubKey(agentId, keyId) {
  if (!confirm("Retire this public key? Clients signing with it are refused at once. This cannot be undone.")) return;
  pubKeysError.value = "";
  try {
    await retireAgentPublicKey(agentId, keyId);
    toast("ok", "Public key retired.");
    await loadPubKeys(agentId);
  } catch (e) {
    pubKeysError.value = e.message;
  }
}

async function submit() {
  formError.value = "";
  if (!fName.value.trim()) { formError.value = "Name is required."; return; }
  if (soulBytes.value > 4096) {
    formError.value = `Personality exceeds 4096 bytes (${soulBytes.value}).`;
    return;
  }
  // One selection supplies both wire fields. Blank = inherit, which clears any
  // stored preferred provider — that combination was inert anyway, so dropping it
  // removes a value that looked like a setting without being one.
  const { providerId, modelId } = splitModelPair(fModelPair.value);
  const body = {
    name:              fName.value.trim(),
    llmModel:          modelId,
    approvalMode:      fApproval.value,
    skills:            fSkills.value,
    mcpServers:        fMcpServers.value,
    mcpTools:          fMcpTools.value.filter(t => fMcpServers.value.some(c => t.startsWith(`mcp:${c}:`))),
    allowedProviders:  fAllowedProviders.value,
    preferredProvider: providerId,
    gatewayEnabled:    fGatewayEnabled.value,
    serviceAgent:      fServiceAgent.value,
  };
  saving.value = true;
  try {
    if (editId.value) {
      await updateAgent(editId.value, body);
      await setAgentSoul(editId.value, fSoul.value);
      toast("ok", "Agent updated.");
      closeModal();
    } else {
      const { agent: newAgent } = await createAgent(body);
      if (fSoul.value.trim()) {
        try {
          await setAgentSoul(newAgent.id, fSoul.value);
        } catch (soulErr) {
          formError.value = `Agent created but personality failed to save: ${soulErr.message}`;
          await load();
          return;
        }
      }
      toast("ok", "Agent created.");
      closeModal();
    }
    await load();
  } catch (e) {
    formError.value = e.message;
  } finally {
    saving.value = false;
  }
}

async function remove(agent) {
  error.value = "";
  try {
    await deleteAgent(agent.id);
    toast("ok", "Agent deleted.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

async function assign(agent) {
  assignError.value = "";
  const raw = assignSubject.value.trim();
  if (!raw) { assignError.value = "Subject is required."; return; }
  try {
    await assignRole({
      user:     subjectRef(raw),
      relation: "usable_by",
      object:   `agent:${agent.id}`,
      section:  AGENT_RELATION,
    });
    toast("ok", "Assignment saved.");
    assignSubject.value = "";
    await load();
  } catch (e) {
    assignError.value = e.message;
  }
}

async function revoke(tuple) {
  error.value = "";
  try {
    await revokeRole(tuple);
    toast("ok", "Assignment revoked.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

// ── AG-06: revoke all sessions of an agent ───────────────────────────────────
// Voids every capability token and owner grant issued to the agent so far and
// parks its existing schedules. Reason required (audited).
const revokeTarget = ref(null);
const revokeReason = ref("");
const revokeError  = ref("");
const revoking     = ref(false);

function askRevokeSessions(agent) {
  revokeTarget.value = agent;
  revokeReason.value = "";
  revokeError.value  = "";
}

async function confirmRevokeSessions() {
  if (!revokeReason.value.trim()) { revokeError.value = "A reason is required."; return; }
  revoking.value = true;
  try {
    await revokeAgentSessions(revokeTarget.value.id, revokeReason.value.trim());
    toast("ok", "Agent sessions revoked.");
    revokeTarget.value = null;
    await load();
  } catch (e) {
    revokeError.value = e.message;
  } finally {
    revoking.value = false;
  }
}

// ── AG-03: agent lifecycle (kill switch) ────────────────────────────────────
// Only an active agent runs. Suspend stops running tasks at their next tool
// call and refuses new runs, API keys and scheduled fires until reactivated;
// retire is final. Both need a reason (audited). Activation needs an owner who
// is not blocked; the broker refuses otherwise and the message is shown.
const statusTarget = ref(null); // { agent, to }
const statusReason = ref("");
const statusError  = ref("");
const statusSaving = ref(false);

async function activate(agent) {
  error.value = "";
  try {
    await setAgentStatus(agent.id, "active");
    toast("ok", "Agent activated.");
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

function askStatus(agent, to) {
  statusTarget.value = { agent, to };
  statusReason.value = "";
  statusError.value  = "";
}

async function confirmStatus() {
  if (!statusReason.value.trim()) { statusError.value = "A reason is required."; return; }
  statusSaving.value = true;
  try {
    const { agent, to } = statusTarget.value;
    await setAgentStatus(agent.id, to, statusReason.value.trim());
    toast("ok", to === "retired" ? "Agent retired." : "Agent suspended.");
    statusTarget.value = null;
    await load();
  } catch (e) {
    statusError.value = e.message;
  } finally {
    statusSaving.value = false;
  }
}

function fmtDate(iso) {
  const d = new Date(iso);
  return isNaN(d) ? iso : d.toLocaleString();
}

function assignedTo(agent) {
  return agent.usable_by ?? agent.usableBy ?? [];
}

const TABLE_COLS = [
  { key: "name",         label: "Name" },
  { key: "llm_model",    label: "Model" },
  { key: "approval_mode",label: "Approval" },
  { key: "_skills",      label: "Skills" },
  { key: "_mcp",         label: "MCP" },
  { key: "_assigned",    label: "Assigned to" },
  { key: "_actions",     label: "",            width: "460px" },
];

// AG-14: owners, status, connectors, tools and key state of every agent.
async function exportInventory(format) {
  error.value = "";
  try {
    const res = await exportAgentInventory(format);
    if (res.forbidden) { error.value = "Only a tenant admin can export the agent inventory."; return; }
    const url = URL.createObjectURL(new Blob([res.text], { type: format === "csv" ? "text/csv" : "application/json" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `aikonos-agent-inventory.${format}` });
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (e) {
    error.value = e.message;
  }
}
</script>

<template>
  <PageShell title="Agents" icon="i-lucide-bot">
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
      <div class="flex flex-wrap items-center gap-2">
        <UButton icon="i-lucide-plus" data-testid="agent-create-btn" @click="openCreate">
          New Agent
        </UButton>
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-download"
          data-testid="agent-inventory-export-json"
          title="Export agent inventory as JSON"
          @click="exportInventory('json')"
        >
          Export inventory (JSON)
        </UButton>
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-download"
          data-testid="agent-inventory-export-csv"
          title="Export agent inventory as CSV"
          @click="exportInventory('csv')"
        >
          Export inventory (CSV)
        </UButton>
      </div>
      <DataTable
        :columns="TABLE_COLS"
        :rows="agents"
        :loading="loading"
        empty-text="No agents yet."
        :row-attrs="{ 'data-testid': 'agent-row' }"
      >
        <template #name="{ row }">
          <div class="font-mono text-xs wrap-break-word">
            {{ row.name }}
            <UBadge
              v-if="row.status"
              :color="STATUS_COLOR[row.status] ?? 'neutral'"
              :data-testid="`agent-status-${row.id}`"
              :title="row.statusReason || ''"
            >
              {{ row.status }}
            </UBadge>
          </div>
        </template>
        <template #llm_model="{ row }">
          <div class="text-muted">{{ row.llm_model || row.llmModel || "default" }}</div>
        </template>
        <template #approval_mode="{ row }">
          <UBadge>{{ row.approval_mode || row.approvalMode || "needs_approval" }}</UBadge>
          <UBadge
            v-if="row.gatewayEnabled || row.gateway_enabled"
            color="info"
            data-testid="gateway-enabled-badge"
          >
            ext
          </UBadge>
          <UBadge
            v-if="row.isDefault"
            :data-testid="`agent-default-${row.id}`"
            title="Runs chats and schedules that pick no agent, with each user's own skills. Cannot be deleted."
          >
            default
          </UBadge>
          <UBadge
            v-if="row.orphaned"
            color="warning"
            :data-testid="`agent-orphaned-${row.id}`"
            title="No owner, or every owner is blocked. Add an owner under Access control → Agents."
          >
            orphaned
          </UBadge>
          <div
            v-if="row.sessionsRevokedAt"
            class="text-muted text-xs"
            :data-testid="`agent-sessions-revoked-${row.id}`"
          >
            sessions revoked {{ fmtDate(row.sessionsRevokedAt) }}
          </div>
        </template>
        <template #_skills="{ row }">{{ (row.skills ?? []).length }}</template>
        <template #_mcp="{ row }">{{ (row.mcp_servers ?? row.mcpServers ?? []).length }}</template>
        <template #_assigned="{ row }">{{ assignedTo(row).length }}</template>
        <template #_actions="{ row }">
          <div class="flex justify-end flex-wrap items-center gap-2">
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :data-testid="`agent-edit-${row.id}`"
              @click="openEdit(row)"
            >
              Edit
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :data-testid="`agent-revoke-sessions-${row.id}`"
              @click="askRevokeSessions(row)"
            >
              Revoke sessions
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              v-if="row.status === 'staged' || row.status === 'suspended'"
              :data-testid="`agent-activate-${row.id}`"
              @click="activate(row)"
            >
              Activate
            </UButton>
            <UButton
              color="error"
              variant="soft"
              size="sm"
              v-if="row.status === 'active'"
              :data-testid="`agent-suspend-${row.id}`"
              @click="askStatus(row, 'suspended')"
            >
              Suspend
            </UButton>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              v-if="row.status && row.status !== 'retired' && !row.isDefault"
              :data-testid="`agent-retire-${row.id}`"
              @click="askStatus(row, 'retired')"
            >
              Retire
            </UButton>
            <UButton
              color="error"
              variant="soft"
              size="sm"
              icon="i-lucide-trash-2"
              v-if="!row.isDefault"
              :data-testid="`agent-delete-${row.id}`"
              data-testid-base="agent-delete-btn"
              @click="remove(row)"
            >
              Delete
            </UButton>
          </div>
        </template>
      </DataTable>
    </template>
    <!-- AG-06: revoke-all reason dialog -->
    <Modal :open="!!revokeTarget" title="Revoke all agent sessions" @close="revokeTarget = null">
      <template v-if="revokeTarget">
        <p class="text-muted">
          {{ revokeTarget.name }}: running tasks stop at their next tool call, existing API keys stop working
          (mint new ones) and existing schedules are parked (recreate them to resume).
        </p>
        <FormField label="Reason (recorded in the audit log)">
          <UTextarea
            class="w-full"
            v-model="revokeReason"
            :rows="3"
            maxlength="500"
            data-testid="agent-revoke-reason"
          ></UTextarea>
        </FormField>
        <UAlert
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          v-if="revokeError"
          data-testid="agent-revoke-error"
        >
          <template #description>{{ revokeError }}</template>
        </UAlert>
      </template>
      <template #footer>
        <UButton
          color="neutral"
          variant="ghost"
          data-testid="agent-revoke-cancel"
          @click="revokeTarget = null"
        >
          Cancel
        </UButton>
        <UButton
          color="error"
          variant="soft"
          size="sm"
          data-testid="agent-revoke-confirm"
          :disabled="revoking || !revokeReason.trim()"
          @click="confirmRevokeSessions"
        >
          Revoke sessions
        </UButton>
      </template>
    </Modal>
    <!-- AG-03: suspend / retire reason dialog -->
    <Modal
      :open="!!statusTarget"
      :title="statusTarget?.to === 'retired' ? 'Retire agent' : 'Suspend agent'"
      @close="statusTarget = null"
    >
      <template v-if="statusTarget">
        <p class="text-muted" v-if="statusTarget.to === 'retired'">
          {{ statusTarget.agent.name }} stops for good: it cannot run or be activated again, and its schedules
          are parked.
        </p>
        <p class="text-muted" v-else>
          {{ statusTarget.agent.name }}: running tasks stop at their next tool call; new chats, API key calls
          and scheduled runs are refused until you activate it again.
        </p>
        <FormField label="Reason (recorded in the audit log)">
          <UTextarea
            class="w-full"
            v-model="statusReason"
            :rows="3"
            maxlength="500"
            data-testid="agent-status-reason"
          ></UTextarea>
        </FormField>
        <UAlert
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          v-if="statusError"
          data-testid="agent-status-error"
        >
          <template #description>{{ statusError }}</template>
        </UAlert>
      </template>
      <template #footer>
        <UButton
          color="neutral"
          variant="ghost"
          data-testid="agent-status-cancel"
          @click="statusTarget = null"
        >
          Cancel
        </UButton>
        <UButton
          color="error"
          variant="soft"
          size="sm"
          data-testid="agent-status-confirm"
          :disabled="statusSaving || !statusReason.trim()"
          @click="confirmStatus"
        >
          {{ statusTarget?.to === "retired" ? "Retire" : "Suspend" }}
        </UButton>
      </template>
    </Modal>
    <!-- Create / Edit modal -->
    <Modal
      :open="showModal"
      size="wide"
      :title="editId ? 'Edit Agent' : 'New Agent'"
      @close="closeModal"
    >
      <div data-testid="agent-modal" class="flex flex-col gap-6">
        <!-- General formError banner (non-name errors shown here) -->
        <UAlert
          color="error"
          variant="subtle"
          icon="i-lucide-circle-alert"
          v-if="formError && formError !== 'Name is required.'"
          role="alert"
        >
          <template #description>
            {{ formError }}
          </template>
        </UAlert>
        <!-- ── Section 1: Identity ── -->
        <FormSection title="Identity" icon="i-lucide-bot">
          <FormField label="Name" :error="nameError" :required="true">
            <UInput
              ref="nameInputRef"
              v-model="fName"
              placeholder="My Agent"
              data-testid="agent-name"
              aria-required="true"
            />
          </FormField>
          <FormField
            label="Model"
            hint="Grouped by the provider that serves it — choosing a model also pins its provider. Leave blank to inherit the tenant default."
          >
            <SelectField v-model="fModelPair" data-testid="agent-model" class="w-full" :items="modelItems" />
            <p v-if="modelWarning" class="text-muted text-xs mt-1" data-testid="agent-model-warning">
              {{ modelWarning }}
            </p>
          </FormField>
        </FormSection>
        <!-- ── Section 2: Capabilities ── -->
        <FormSection title="Capabilities" icon="i-lucide-wrench">
          <FormField group label="Skills">
            <CheckList
              :items="skillItems"
              :selected="fSkills"
              testid-prefix="skill-"
              :searchable="true"
              empty-text="No skills configured."
              @toggle="toggleSkill"
            />
          </FormField>
          <FormField group label="MCP servers">
            <CheckList
              :items="mcpItems"
              :selected="fMcpServers"
              testid-prefix="mcp-"
              :searchable="true"
              empty-text="No MCP connections configured."
              @toggle="toggleMcp"
            />
          </FormField>
          <FormField
            group
            v-for="connId in fMcpServers"
            :key="connId"
            :label="`Tools on ${mcpConnName(connId)}`"
          >
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              type="button"
              :data-testid="`mcp-preset-readonly-${connId}`"
              @click="applyReadOnlyPreset(connId)"
            >
              Read-only preset
            </UButton>
            <CheckList
              :items="mcpToolItems(connId)"
              :selected="fMcpTools"
              testid-prefix="mcptool-"
              :searchable="true"
              empty-text="No tools discovered."
              @toggle="toggleMcpTool"
            />
          </FormField>
        </FormSection>
        <!-- ── Section 3: Behavior ── -->
        <FormSection title="Behavior" icon="i-lucide-sliders-horizontal">
          <FormField label="Approval mode">
            <SelectField
              v-model="fApproval"
              data-testid="agent-approval"
              :items="[
                { label: 'needs_approval', value: 'needs_approval' },
                { label: 'auto', value: 'auto' },
              ]"
              class="w-full sm:w-56"
            />
          </FormField>
          <FormField label="External API access">
            <USwitch
              label="Allow invocation via external :8090 surface (gateway_enabled)"
              v-model="fGatewayEnabled"
              data-testid="agent-gateway-enabled"
              aria-label="Allow invocation via external :8090 surface"
            />
          </FormField>
          <FormField label="Service agent">
            <USwitch
              label="Service agent (external keys without a user)"
              v-model="fServiceAgent"
              data-testid="agent-service-agent"
              aria-label="Service agent (external keys without a user)"
            />
          </FormField>
          <FormField
            label="Personality"
            :error="soulBytes > 4096 ? `Exceeds 4096 bytes (${soulBytes})` : ''"
          >
            <UTextarea
              class="w-full"
              v-model="fSoul"
              data-testid="agent-soul"
              :rows="8"
              :ui="{ base: 'font-mono' }"
              placeholder="Optional freeform personality / system-prompt appendix (markdown)."
            />
            <ByteCounter :value="soulBytes" :max="4096" />
          </FormField>
        </FormSection>
        <!-- ── Section 4: Access (edit only) ── -->
        <FormSection v-if="editId" title="Access" icon="i-lucide-users">
          <FormField label="Assign to (user:email or group:name)">
            <div class="flex gap-2">
              <UInput
                v-model="assignSubject"
                placeholder="user:alice@example.com"
                data-testid="assign-subject"
              />
              <UButton
                color="neutral"
                variant="outline"
                size="sm"
                data-testid="assign-btn"
                @click="assign(agents.find((a) => a.id === editId))"
              >
                Assign
              </UButton>
            </div>
            <div v-if="assignError" class="text-sm text-error">{{ assignError }}</div>
          </FormField>
          <div class="flex flex-col gap-1">
            <div
              v-for="subj in assignedTo(agents.find((a) => a.id === editId) ?? {})"
              :key="subj"
              class="flex items-center justify-between gap-2"
            >
              <span class="font-mono text-xs break-all">{{ subj }}</span>
              <UButton
                color="error"
                variant="soft"
                size="sm"
                icon="i-lucide-trash-2"
                data-testid="revoke-assignment-btn"
                @click="
                  revoke({
                    user: subj,
                    relation: 'usable_by',
                    object: `agent:${editId}`,
                    section: AGENT_RELATION,
                  })
                "
              >
                Revoke
              </UButton>
            </div>
          </div>
        </FormSection>
        <!-- ── Section 5: API keys (edit only) ── -->
        <FormSection v-if="editId" title="API keys" icon="i-lucide-key-round">
          <!-- Raw key shown once after minting -->
          <UAlert
            v-if="newRawKey"
            color="warning"
            variant="subtle"
            icon="i-lucide-key-round"
            title="Copy it now — it will not be shown again."
            data-testid="new-raw-key"
          >
            <template #description>
              <code class="font-mono text-xs break-all">{{ newRawKey }}</code>
            </template>
            <template #actions>
              <UButton
                color="neutral"
                variant="outline"
                size="sm"
                icon="i-lucide-copy"
                label="Copy"
                data-testid="copy-key-btn"
                @click="copyKey"
              />
            </template>
          </UAlert>
          <!-- Existing keys list -->
          <div v-if="keysError" class="text-sm text-error">{{ keysError }}</div>
          <div v-if="keysLoading" class="text-muted">Loading keys…</div>
          <div
            v-for="key in apiKeys"
            :key="key.id"
            class="flex items-center justify-between gap-2"
            data-testid="api-key-row"
          >
            <div class="flex min-w-0 flex-1 flex-col">
              <span class="font-mono text-xs break-all">{{ key.keyPrefix }}…</span>
              <UBadge v-if="key.label" class="self-start">{{ key.label }}</UBadge>
              <span
                v-if="keyExpiry(key).text"
                class="text-xs text-muted"
                :class="{ 'key-expiring text-warning': keyExpiry(key).warn }"
                data-testid="api-key-expiry"
                >{{ keyExpiry(key).text }}</span
              >
              <span class="text-xs text-muted" data-testid="api-key-last-used">{{ lastUsedText(key) }}</span>
            </div>
            <UButton
              color="error"
              variant="soft"
              size="sm"
              icon="i-lucide-trash-2"
              :data-testid="`revoke-key-${key.id}`"
              @click="revokeKey(editId, key.id)"
            >
              Revoke
            </UButton>
          </div>
          <div v-if="!keysLoading && apiKeys.length === 0" class="text-muted">No API keys yet.</div>
          <!-- Mint a new key -->
          <div class="flex flex-wrap items-center gap-2">
            <UInput
              v-model="mintLabel"
              placeholder="Label (optional)"
              data-testid="mint-key-label"
              class="w-full sm:w-48"
            />
            <label class="flex items-center gap-2 text-xs text-muted">
              Expires in
              <UInput
                v-model.number="mintTtlDays"
                type="number"
                min="1"
                :max="keysMaxTtl"
                data-testid="mint-key-ttl"
                class="w-28"
                aria-label="Key lifetime in days"
              />
              days
            </label>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              data-testid="mint-key-btn"
              @click="mintKey(editId)"
            >
              Mint key
            </UButton>
          </div>
        </FormSection>
        <!-- ── Section 6: Public keys (AG-05, edit only) ── -->
        <FormSection v-if="editId" title="Public keys" icon="i-lucide-key-round">
          <p class="text-xs text-muted">
            The agent signs a short-lived JWT client assertion with its private key instead of sending an API
            key. Rotate by registering the new key, then retiring the old one.
          </p>
          <div v-if="pubKeysError" class="text-sm text-error" data-testid="public-key-error">
            {{ pubKeysError }}
          </div>
          <div
            v-for="key in pubKeys"
            :key="key.id"
            class="flex items-center justify-between gap-2"
            data-testid="public-key-row"
          >
            <div class="flex min-w-0 flex-1 flex-col">
              <span class="font-mono text-xs break-all" data-testid="public-key-kid">{{ key.kid }}</span>
              <UBadge class="self-start" data-testid="public-key-alg">{{ key.alg }}</UBadge>
              <span
                v-if="keyExpiry(key).text"
                class="text-xs text-muted"
                :class="{ 'key-expiring text-warning': keyExpiry(key).warn }"
                data-testid="public-key-expiry"
                >{{ keyExpiry(key).text }}</span
              >
              <span class="text-xs text-muted" data-testid="public-key-last-used">{{
                lastUsedText(key)
              }}</span>
            </div>
            <UButton
              color="error"
              variant="soft"
              size="sm"
              icon="i-lucide-trash-2"
              :data-testid="`retire-public-key-${key.id}`"
              @click="retirePubKey(editId, key.id)"
            >
              Retire
            </UButton>
          </div>
          <div v-if="pubKeys.length === 0" class="text-muted">No public keys yet.</div>
          <UTextarea
            class="w-full"
            v-model="pubKeyText"
            :rows="4"
            placeholder="-----BEGIN PUBLIC KEY----- … or a public JWK (P-256 or Ed25519)"
            aria-label="Public key (PEM or JWK)"
            data-testid="public-key-input"
          ></UTextarea>
          <div class="flex flex-wrap items-center gap-2">
            <UInput
              v-model="pubKeyKid"
              placeholder="kid (optional)"
              aria-label="Key id (kid)"
              data-testid="public-key-kid-input"
              class="w-full sm:w-48"
            />
            <label class="flex items-center gap-2 text-xs text-muted">
              Expires in
              <UInput
                v-model.number="pubKeyTtlDays"
                type="number"
                min="1"
                :max="keysMaxTtl"
                data-testid="public-key-ttl"
                class="w-28"
                aria-label="Public key lifetime in days"
              />
              days
            </label>
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              data-testid="register-public-key-btn"
              @click="registerPubKey(editId)"
            >
              Register key
            </UButton>
          </div>
        </FormSection>
      </div>
      <template #footer>
        <UButton color="neutral" variant="ghost" @click="closeModal">Cancel</UButton>
        <UButton
          :loading="saving"
          data-testid="agent-save-btn"
          :disabled="soulBytes > 4096 || saving"
          @click="submit"
        >
          {{ editId ? "Save" : "Create" }}
        </UButton>
      </template>
    </Modal>
  </PageShell>
</template>
