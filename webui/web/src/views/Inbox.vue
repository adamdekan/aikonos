<script setup>
import PageShell from "../components/ui/PageShell.vue";
import { ref, onMounted, nextTick } from "vue";
import { useRouter } from "vue-router";
import { useUserStore } from "../store/user.js";
import { useInboxStore } from "../store/inbox.js";
import { usePromptStore } from "../store/prompt.js";
import ErrorBanner from "../components/ui/ErrorBanner.vue";

import { useToast } from "../components/ui/useToast.js";
import EnvelopeRow from "./inbox/EnvelopeRow.vue";
import PendingApprovals from "./inbox/PendingApprovals.vue";
import SkillTransferModal from "../components/SkillTransferModal.vue";
import { listInbox, delegate, dismiss } from "../api/inbox.js";

// Gate: set to true when the delegate form should be visible again.
const SHOW_DELEGATE_FORM = false;

const router      = useRouter();
const userStore   = useUserStore();
const inboxStore  = useInboxStore();
const promptStore = usePromptStore();
const { push }    = useToast();

const envelopes = ref([]);
const error     = ref("");
const loading   = ref(false);

// Delegate form state (kept for future use — not currently shown).
const delegateTo      = ref("");
const delegateIntent  = ref("");
const delegateScopes  = ref("");
const delegateMaxCost = ref(50);
const delegateResult  = ref("");

// Ref for the list container — used for post-dismiss focus management.
const listRef = ref(null);

async function load() {
  error.value = "";
  try {
    const data = await listInbox();
    envelopes.value = data.envelopes ?? [];
    inboxStore.setCount(envelopes.value.length);
  } catch (e) {
    error.value = e.message || "Failed to load inbox";
  }
}

// The envelope's sender and limits (AG-11), for the chat's delegation banner.
function delegationOf(env) {
  return {
    from: env.fromDisplayName || env.fromUserId,
    scopes: env.attenuatedScopes ?? [],
    maxCost: Number(env.maxCostUnits ?? 0),
  };
}

async function sendToAgent(env) {
  const intent = env.task?.intent ?? "";
  if (!intent.trim()) {
    push("error", "Nothing to send");
    return;
  }
  promptStore.set(intent, env.envelopeId, delegationOf(env));
  try {
    await dismiss(env.envelopeId);
  } catch (e) {
    // Dismiss failure must not block opening the chat — surface it and proceed.
    push("error", e.message || "Failed to remove delegation");
  }
  router.push("/chat");
}

function startSession(env) {
  promptStore.setPrefill(env.task?.intent ?? "", env.envelopeId, delegationOf(env));
  router.push("/chat");
}

// ── Skill transfer review ──────────
const reviewTarget  = ref(null); // the envelope being reviewed
const reviewVisible = ref(false);

function reviewTransfer(env) {
  reviewTarget.value  = env;
  reviewVisible.value = true;
}

function closeReview() {
  reviewVisible.value = false;
}

async function onTransferAccepted() {
  reviewVisible.value = false;
  push("ok", "Skill installed.");
  await load();
}

async function okDismiss(id) {
  error.value = "";

  // Optimistic remove.
  const idx = envelopes.value.findIndex((e) => e.envelopeId === id);
  const removed = idx !== -1 ? envelopes.value.splice(idx, 1)[0] : null;
  inboxStore.setCount(envelopes.value.length);

  // Move focus before the row is torn down.
  await nextTick();
  if (listRef.value) {
    const nextBtn = listRef.value.querySelector(`[data-testid^="send-to-agent-"]`);
    if (nextBtn) {
      nextBtn.focus();
    }
  }

  try {
    await dismiss(id);
    push("ok", "Dismissed");
  } catch (e) {
    // Restore on failure.
    if (removed !== null) {
      envelopes.value.splice(idx, 0, removed);
      inboxStore.setCount(envelopes.value.length);
    }
    error.value = e.message || "Failed to dismiss";
    push("error", e.message || "Failed to dismiss");
  }
}

async function submitDelegate() {
  error.value = "";
  delegateResult.value = "";
  try {
    const scopes = delegateScopes.value.split(",").map(s => s.trim()).filter(Boolean);
    const result = await delegate({
      to:      delegateTo.value.trim(),
      intent:  delegateIntent.value.trim(),
      scopes,
      maxCost: Number(delegateMaxCost.value),
    });
    delegateResult.value = `Delegated — envelope ${result.envelopeId ?? "sent"}`;
    delegateTo.value     = "";
    delegateIntent.value = "";
    delegateScopes.value = "";
  } catch (e) {
    error.value = e.message || "Delegation failed";
  }
}

onMounted(async () => {
  loading.value = true;
  try {
    await load();
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <PageShell title="Inbox" icon="i-lucide-inbox">
    <template #badge>
      <UBadge v-if="envelopes.length > 0" :aria-label="`${envelopes.length} pending delegations`">
        {{ envelopes.length }}
      </UBadge>
    </template>
    <ErrorBanner v-if="error" :message="error" />
    <!-- Body states: loading > empty > list -->
    <div v-if="loading" class="flex justify-center py-12">
      <UIcon
        name="i-lucide-loader-circle"
        class="size-6 animate-spin text-muted"
        aria-label="Loading"
      />
    </div>
    <template v-else>
      <PendingApprovals :focus-task="String($route.query.approval ?? '')" />
      <section class="flex flex-col gap-3">
        <h3 class="text-sm font-semibold text-highlighted">Pending delegations</h3>
        <UEmpty
          v-if="envelopes.length === 0 && !error"
          icon="i-lucide-inbox"
          description="No pending delegations."
        />
        <ul v-else class="flex flex-col gap-2" ref="listRef">
          <EnvelopeRow
            v-for="env in envelopes"
            :key="env.envelopeId"
            :envelope="env"
            @send-to-agent="sendToAgent"
            @start-session="startSession"
            @dismiss="okDismiss"
            @review="reviewTransfer"
          />
        </ul>
      </section>
    </template>
    <SkillTransferModal
      :envelope-id="reviewTarget?.envelopeId ?? ''"
      :from-display-name="reviewTarget?.fromDisplayName ?? reviewTarget?.fromUserId ?? ''"
      :visible="reviewVisible"
      @close="closeReview"
      @accepted="onTransferAccepted"
    />
    <!-- Delegate form (hidden until SHOW_DELEGATE_FORM is enabled) -->
    <section v-if="SHOW_DELEGATE_FORM" class="flex flex-col gap-3">
      <h3 class="text-sm font-semibold text-highlighted">Delegate a task</h3>
      <form class="flex max-w-xl flex-col gap-3" data-testid="delegate-form" @submit.prevent="submitDelegate">
        <UInput
          v-model="delegateTo"
          class="w-full"
          placeholder="Delegate to (user@example.com)"
          data-testid="delegate-to"
          required
        />
        <UInput
          v-model="delegateIntent"
          class="w-full"
          placeholder="Task intent"
          data-testid="delegate-intent"
          required
        />
        <UInput
          v-model="delegateScopes"
          class="w-full"
          placeholder="Scopes (comma-separated, e.g. siem:read)"
          data-testid="delegate-scopes"
        />
        <div class="flex flex-wrap items-center gap-2">
          <label class="text-sm" for="delegate-max-cost">Max cost units</label>
          <UInput
            id="delegate-max-cost"
            v-model.number="delegateMaxCost"
            class="w-28"
            type="number"
            min="0"
            data-testid="delegate-max-cost"
          />
        </div>
        <div class="flex justify-end gap-2">
          <UButton icon="i-lucide-send" type="submit">Delegate</UButton>
        </div>
        <p v-if="delegateResult" class="text-sm text-muted">{{ delegateResult }}</p>
      </form>
    </section>
  </PageShell>
</template>
