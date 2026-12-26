<script setup>
// Inline approval card in the chat transcript (AG-07): the one place a chat
// decides a gated call of its run. It comes from the live stream or, after a
// reload or on reopening the session, from the broker's pending list. Approve
// and Deny go to the broker with the args digest shown (slice 2: a live run
// wakes on its broker poll). A step-up gate never asks its requester for a
// vote (n >= 2, separation of duty), so its MFA re-sign-in (AG-13) lives in the
// approvers' Inbox, not here.
import { ref, computed, onMounted, onBeforeUnmount } from "vue";
import { get, post } from "../api/client.js";
import { decideApproval, withdrawApproval } from "../api/approvals.js";
import ArgsView from "./ArgsView.vue";
import { revealHidden } from "../lib/revealHidden.js";

const AWAITING_APPROVAL = 4; // broker TaskStatus

const props = defineProps({
  // ApprovalInfo (stream / gateway /approvals) or one built from a broker
  // pending approval: toolCallId, taskId, toolId, args, argsDigest, stepUp,
  // requiresN, approvals, ownerMayApprove, reason.
  request: { type: Object, required: true },
});
const emit = defineEmits(["done"]);

const root = ref(null);
const busy = ref("");          // "approve" | "deny" while a decision is in flight
const error = ref("");
const reviewed = ref(false);
const voted = ref(false);      // our vote is in, more approvers are due
const gone = ref("");          // the run that asked no longer exists
const approvals = ref(null);   // live vote count from the run's /approvals entry

const id = computed(() => props.request.toolCallId);
const highRisk = computed(() => !!(props.request.stepUp || props.request.risk === "high"));
// Under separation of duty (n >= 2) the run's own user may not vote: the card
// waits for the others, who decide from their Inbox, and can only withdraw
// (the broker then closes the request and cancels its task).
const waitingFor = computed(() =>
  props.request.ownerMayApprove === false || voted.value
    ? Math.max(1, (props.request.requiresN ?? 1) - (approvals.value ?? props.request.approvals ?? 0) - (voted.value ? 1 : 0))
    : 0
);

// While waiting on others, re-read the run's approval (the gateway keeps its
// vote count current from the broker) so the count drops as they vote. The
// card goes away when the request resolves, which stops the poll.
const POLL_MS = 5000;
let poll;
async function refreshCount() {
  if (!waitingFor.value || gone.value || busy.value) return;
  try {
    const a = ((await get("/approvals")).approvals ?? []).find((x) => x.toolCallId === id.value);
    if (a && typeof a.approvals === "number") approvals.value = a.approvals;
  } catch {
    // Best effort: the next tick retries.
  }
}

onMounted(() => {
  root.value?.scrollIntoView?.({ block: "nearest" });
  poll = setInterval(refreshCount, POLL_MS);
});
onBeforeUnmount(() => clearInterval(poll));

// The gateway holds an approval only while its run waits on it; a reload or a
// gateway restart ends the run, the broker keeps the request.
async function runIsLive() {
  try {
    return ((await get("/approvals")).approvals ?? []).some((a) => a.toolCallId === id.value);
  } catch {
    return true; // unknown: do not claim the run is gone
  }
}

async function respond(approved) {
  if (busy.value) return;
  busy.value = approved ? "approve" : "deny";
  error.value = "";
  const { taskId, argsDigest = "" } = props.request;
  try {
    if (waitingFor.value && taskId) {
      // Withdraw: the requester has no vote, so the broker closes the request
      // and cancels its task; then the run's own wait is ended (it is gone
      // after a reload, which is fine: nothing is left waiting).
      await withdrawApproval(taskId);
      await post(`/approve/${encodeURIComponent(id.value)}`, { body: { approved: false, argsDigest } }).catch(() => {});
      emit("done", id.value);
      return;
    }
    if (!taskId) {
      // A request that names no broker task: only its run's wait can end it.
      const r = await post(`/approve/${encodeURIComponent(id.value)}`, { body: { approved, argsDigest } });
      if (r?.resolved) emit("done", id.value);
      else gone.value = "The run that asked for this is no longer running (the page was reloaded or the gateway restarted). Nothing was decided.";
      return;
    }
    const live = await runIsLive();
    const r = await decideApproval(taskId, approved, argsDigest);
    if (!live) {
      gone.value = `${approved ? "Approved" : "Denied"}, but the run that asked for it is no longer running (the page was reloaded or the gateway restarted), so it will not continue. Send your request again.`;
    } else if (approved && r?.newStatus === AWAITING_APPROVAL) {
      voted.value = true;
    } else {
      emit("done", id.value);
    }
  } catch (e) {
    error.value = e?.message || "Decision failed. Please try again.";
  } finally {
    busy.value = "";
  }
}
</script>

<template>
  <section
    ref="root"
    class="flex max-w-xl flex-col gap-3 rounded-lg border border-primary/50 bg-(--bg-elevated) p-4"
    role="group"
    :aria-label="`Approval for ${request.toolId}`"
    :data-testid="`chat-approval-${id}`"
  >
    <header class="flex flex-wrap items-center gap-2">
      <UIcon name="i-lucide-wrench" class="size-4 text-primary" />
      <code class="min-w-0 font-mono text-sm font-semibold break-all">{{ request.toolId }}</code>
      <UBadge :color="request.stepUp ? 'warning' : 'primary'">
        {{ request.stepUp ? "STEP-UP" : "APPROVAL" }}
      </UBadge>
    </header>
    <p v-if="request.reason" class="ac-reason text-sm whitespace-pre-wrap text-muted">
      {{ revealHidden(request.reason) }}
    </p>
    <details class="ac-args rounded-md border border-default bg-default p-3" open>
      <summary class="mb-2 cursor-pointer text-sm font-medium">Arguments</summary>
      <ArgsView :args="request.args ?? null" />
    </details>
    <p v-if="gone" class="text-sm text-warning" role="status" :data-testid="`chat-approval-gone-${id}`">
      {{ gone }}
    </p>
    <template v-else>
      <div
        v-if="waitingFor"
        class="text-sm text-muted"
        role="status"
        :data-testid="`chat-approval-waiting-${id}`"
      >
        Waiting for {{ waitingFor }} more approver{{ waitingFor === 1 ? "" : "s" }}.
        <template v-if="!voted">
          You cannot approve your own request; they decide from their Inbox.
        </template>
      </div>
      <USwitch
        v-if="highRisk && !waitingFor"
        label="I have reviewed the arguments"
        v-model="reviewed"
        aria-label="I have reviewed the arguments"
        :data-testid="`chat-approval-reviewed-${id}`"
      />
      <p v-if="error" class="text-sm text-error" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          :disabled="!!busy"
          :aria-busy="busy === 'deny'"
          :data-testid="`chat-deny-${id}`"
          @click="respond(false)"
        >
          {{
            busy === "deny" ? (waitingFor ? "Withdrawing…" : "Denying…") : waitingFor ? "Withdraw" : "Deny"
          }}
        </UButton>
        <UButton
          size="sm"
          v-if="!waitingFor"
          :disabled="!!busy || (highRisk && !reviewed)"
          :aria-busy="busy === 'approve'"
          :data-testid="`chat-approve-${id}`"
          @click="respond(true)"
        >
          {{ busy === "approve" ? "Approving…" : "Approve" }}
        </UButton>
      </div>
    </template>
  </section>
</template>
