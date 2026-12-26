<script setup>
import { ref, computed, watch, nextTick, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import { usePromptStore } from "../store/prompt.js";
import { useChatStore } from "../store/chat.js";
import { useSessionsStore } from "../store/sessions.js";
import { useAgentsStore } from "../store/agents.js";
import MessageList from "../components/MessageList.vue";
import Composer from "../components/Composer.vue";
import SessionUsage from "../components/SessionUsage.vue";
import ApprovalCard from "../components/ApprovalCard.vue";
import Modal from "../components/ui/Modal.vue";
import FormField from "../components/ui/FormField.vue";
import ErrorBanner from "../components/ui/ErrorBanner.vue";
import { useDiscoveryStore } from "../store/discovery.js";
import { useApprovals } from "../composables/useApprovals.js";
import { listPendingApprovals } from "../api/approvals.js";
import { useSoulEditor } from "../composables/useSoulEditor.js";
import { useSessionLifecycle } from "../composables/useSessionLifecycle.js";
import { useDelegation } from "../composables/useDelegation.js";
import { createMessageHelpers, useAguiRun } from "../composables/useAguiRun.js";

const route         = useRoute();
const router        = useRouter();
const promptStore   = usePromptStore();
const chatStore     = useChatStore();
const sessionsStore = useSessionsStore();
const agentsStore   = useAgentsStore();

const agentId = computed(() => route.query.agent || "");

// Bind to the current buffer via computed so messages + threadId stay reactive to
// store resets and session switches (currentBuffer() reads activeSessionId ref).
const buffer   = computed(() => chatStore.currentBuffer());
const messages = computed(() => buffer.value.messages);
const threadId = computed(() => buffer.value.threadId);

function agentName() {
  if (!agentId.value) return "";
  const agent = agentsStore.assigned.find(a => a.id === agentId.value);
  return agent?.name ?? "";
}

const discoveryStore = useDiscoveryStore();
// True while any discovery dataset (mention/tool palette source) is failing.
const discoveryFailed = computed(() =>
  Object.values(discoveryStore.errors).some((e) => e !== null)
);

const { approvals, addApproval, removeApproval, onApprovalRequest, onApprovalResolved, scheduleOneShotPoll, stopPolling, resetApprovals } = useApprovals(threadId);

const {
  soulEditable, showSoulModal, soulDraft, soulDraftBytes, soulError, soulSaving,
  loadSoul, openSoulModal, saveSoul,
} = useSoulEditor(agentId);

const { maybeCreateSession, persistSessionMessages, readSavedMessages, initResume } = useSessionLifecycle({
  route, router, chatStore, sessionsStore, agentId, agentName, messages,
});

const { addUser, currentAssistant, findTool } = createMessageHelpers(messages, chatStore);

// Shared with useAguiRun (submit/runChat) — created here rather than inside either
// composable to avoid a circular construction order (useDelegation needs draft +
// addUser; useAguiRun needs pendingDelegation from useDelegation).
const draft = ref("");
// Inbox delegation this chat handles (AG-17) — seeded from promptStore on mount
// and sent with every run of this chat, so its limits (AG-11) bind follow-ups too.
const pendingEnvelopeId = ref("");
// Sender and limits of that delegation (AG-11) — shown as a banner for the chat.
const delegation = ref(null);
// Leaving the delegated session (another session, a new chat) ends the
// delegation for this view. The first send promotes the draft (no id → id),
// which keeps it.
watch(() => chatStore.activeSessionId, (id, prev) => {
  if (prev && id !== prev) {
    pendingEnvelopeId.value = "";
    delegation.value = null;
  }
});

const { pendingDelegation, cancelDelegate, confirmDelegate } = useDelegation({
  draft,
  addUser,
  messages,
  persist: () => chatStore.persist(),
});

const { running, textStreaming, reconnecting, stop, submit, editAndResend, resume, leave, retry } = useAguiRun({
  draft,
  messages,
  chatStore,
  threadId,
  agentId,
  addUser,
  currentAssistant,
  findTool,
  onApprovalRequest,
  onApprovalResolved,
  scheduleOneShotPoll,
  stopPolling,
  resetApprovals,
  maybeCreateSession,
  persistSessionMessages,
  readSavedMessages,
  pendingDelegation,
  pendingEnvelopeId,
});

// AG-07: a reload or a reopened session finds its open approvals in the
// broker: each tool call that waited on one keeps its task id. The broker list
// holds only requests this user may decide; a run that is over is told apart by
// the card when deciding.
async function loadSessionApprovals() {
  const waiting = new Map();
  for (const m of messages.value) {
    for (const t of m.tools ?? []) if (t.taskId && !t.done) waiting.set(t.taskId, t);
  }
  if (!waiting.size) return;
  try {
    for (const a of (await listPendingApprovals()).approvals ?? []) {
      const tool = waiting.get(a.taskId);
      if (!tool) continue;
      const step = a.steps?.[0] ?? {};
      addApproval({
        toolCallId: tool.id,
        taskId: a.taskId,
        toolId: step.toolId ?? tool.name,
        args: step.args ?? null,
        argsDigest: a.argsDigest,
        stepUp: a.stepUp,
        requiresN: a.requiresN,
        approvals: a.approvals,
        ownerMayApprove: true,
        reason: a.stepUp ? "elevated (step-up) approval required" : "human approval required",
      });
    }
  } catch {
    // Best effort: the Inbox lists the same requests.
  }
}

// A switched or reloaded conversation shows its own approvals only, and picks
// up its own answer if one is still being written.
watch(messages, () => {
  leave();
  if (running.value) return;
  resetApprovals();
  loadSessionApprovals();
  if (chatStore.activeSessionId) resume();
});

// ── per-message actions ───────────────────────────────────────────────────────

const composerRef = ref(null);

// Reply: seed the composer with a short blockquote of the assistant message so
// the user's follow-up carries visible context, then focus the input.
function onReply(text) {
  const snippet = (text ?? "").split("\n").find((l) => l.trim()) ?? "";
  const quoted = snippet.slice(0, 200);
  draft.value = quoted ? `> ${quoted}\n\n` : "";
  nextTick(() => composerRef.value?.focus?.());
}

// Edit: replace the user turn at `index` and re-run from there.
function onEdit(index, newText) {
  editAndResend(index, newText);
}

// ── lifecycle ────────────────────────────────────────────────────────────────

// Reload soul whenever the active named agent changes.
watch(agentId, (id) => { loadSoul(id); });

onMounted(async () => {
  // Load soul for the named agent (if any) — non-blocking, errors hidden.
  loadSoul(agentId.value);
  // Load discovery datasets (skill bundles, delegatable users/groups, files) —
  // non-blocking, errors are recorded on the store; palettes degrade to empty.
  discoveryStore.load();

  await initResume();

  pendingEnvelopeId.value = promptStore.takeEnvelopeId();
  const deleg = promptStore.takeDelegation();
  delegation.value = pendingEnvelopeId.value ? deleg : null;

  // Two independent prefill paths — callers set exactly ONE, never both.
  // pending = auto-submit path (sets draft AND calls submit immediately).
  // prefill = draft-only path (sets draft, no submit; used by inbox "Start a new session").
  const pending = promptStore.pending;
  if (pending) {
    promptStore.clear();
    draft.value = pending;
    await submit();
  }

  if (promptStore.prefill) {
    draft.value = promptStore.prefill;
    promptStore.clearPrefill();
  }
});
</script>

<template>
  <UDashboardPanel :ui="{ body: 'gap-0 overflow-hidden p-0 sm:gap-0 sm:p-0' }">
    <template #header>
      <UDashboardNavbar
        :title="agentName() || 'Chat'"
        :icon="agentId ? 'i-lucide-bot' : 'i-lucide-message-square'"
      >
        <template #right>
          <!-- Only shown when the caller can edit the agent's personality. -->
          <UButton
            v-if="agentId && soulEditable !== null"
            color="neutral"
            variant="outline"
            icon="i-lucide-sparkles"
            label="Personality"
            data-testid="personality-btn"
            @click="openSoulModal"
          />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <UAlert
        v-if="delegation"
        color="info"
        variant="subtle"
        icon="i-lucide-send"
        role="note"
        class="mx-auto mt-4 w-[calc(100%-2rem)] max-w-3xl shrink-0"
        data-testid="delegation-banner"
      >
        <template #description>
          Delegated by {{ delegation.from }}, limited to:
          {{ delegation.scopes.length ? delegation.scopes.join(", ") : "no scopes" }}
          <template v-if="delegation.maxCost > 0">(max {{ delegation.maxCost }} cost units)</template>
        </template>
      </UAlert>
      <ErrorBanner
        v-if="discoveryFailed"
        class="mx-auto mt-4 w-[calc(100%-2rem)] max-w-3xl shrink-0"
        message="Mention and tool palettes unavailable"
      >
        <template #action>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            data-testid="discovery-retry-btn"
            @click="discoveryStore.refresh()"
          >
            Retry
          </UButton>
        </template>
      </ErrorBanner>
      <MessageList
        :messages="messages"
        :running="running"
        :text-streaming="textStreaming"
        :attention="approvals.length > 0"
        @reply="onReply"
        @edit="onEdit"
        @retry="retry"
      >
        <ApprovalCard v-for="a in approvals" :key="a.toolCallId" :request="a" @done="removeApproval" />
        <UAlert
          v-if="reconnecting"
          color="warning"
          variant="subtle"
          icon="i-lucide-wifi-off"
          role="status"
          description="Connection lost. Reconnecting…"
          data-testid="chat-reconnecting"
        />
      </MessageList>
      <!-- Personality editor modal -->
      <Modal :open="showSoulModal" title="Agent Personality" @close="showSoulModal = false">
        <FormField label="Personality (markdown, ≤ 4096 bytes)" :error="soulError">
          <UTextarea
            class="w-full"
            v-model="soulDraft"
            data-testid="soul-textarea"
            :rows="8"
            :ui="{ base: 'font-mono' }"
            placeholder="Describe how this agent should behave…"
          />
          <span :class="['text-xs tabular-nums', soulDraftBytes > 4096 ? 'text-error' : 'text-muted']"
            >{{ soulDraftBytes }} / 4096 bytes</span
          >
        </FormField>
        <template #footer>
          <UButton color="neutral" variant="ghost" @click="showSoulModal = false">Cancel</UButton>
          <UButton
            data-testid="soul-save-btn"
            :disabled="soulSaving || soulDraftBytes > 4096"
            @click="saveSoul"
          >
            {{ soulSaving ? "Saving…" : "Save" }}
          </UButton>
        </template>
      </Modal>
      <!-- Delegation confirm modal -->
      <Modal :open="!!pendingDelegation" title="Delegate task" @close="cancelDelegate">
        <template v-if="pendingDelegation">
          <p v-if="pendingDelegation.target.groupId != null">
            Delegate to group <strong>{{ pendingDelegation.target.displayName }}</strong> ({{
              pendingDelegation.target.memberCount
            }}
            people)?
          </p>
          <p v-else>
            Delegate to <strong>{{ pendingDelegation.target.displayName }}</strong>:
          </p>
          <p class="rounded-md bg-elevated p-3 text-sm break-words whitespace-pre-wrap">
            {{ pendingDelegation.text }}
          </p>
        </template>
        <template #footer>
          <UButton
            color="neutral"
            variant="ghost"
            data-testid="delegate-cancel-btn"
            @click="cancelDelegate"
          >
            Cancel
          </UButton>
          <UButton data-testid="delegate-confirm-btn" @click="confirmDelegate">Confirm</UButton>
        </template>
      </Modal>
    </template>
    <template #footer>
      <div class="shrink-0 px-4 pb-4 sm:px-6">
        <div class="mx-auto flex w-full max-w-3xl flex-col gap-1.5">
          <SessionUsage
            :session-id="chatStore.activeSessionId || ''"
            :running="running"
            :has-content="messages.length > 0"
          />
          <Composer
            ref="composerRef"
            v-model="draft"
            :running="running"
            placeholder="Message Aikonos…"
            @submit="submit"
            @stop="stop"
          />
        </div>
      </div>
    </template>
  </UDashboardPanel>
</template>
