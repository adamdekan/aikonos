<script setup>
// Pending approvals held by the broker (AG-07): every approval the signed-in
// user may decide, including the second vote of a 2-of-n gate requested in
// someone else's session. Approve/Deny call the broker's ApproveTask through
// the gateway. A step-up approval refused for want of a recent MFA sign-in
// (AG-13) offers a fresh sign-in, then retries the approval.
import { ref, onMounted, nextTick } from "vue";
import ArgsView from "../../components/ArgsView.vue";
import { listPendingApprovals, decideApproval, isStepUpRequired } from "../../api/approvals.js";
import { stepUpSignin } from "../../auth/oidc.js";

// AG-07: the deep link in an approval notification (/inbox?approval=<taskId>)
// marks and scrolls to that request.
const props = defineProps({ focusTask: { type: String, default: "" } });

const approvals = ref([]);
const error = ref("");
const busy = ref("");
const stepUp = ref(null); // { taskId, acr } while a fresh MFA sign-in is due

async function load() {
  try {
    approvals.value = (await listPendingApprovals()).approvals ?? [];
    if (props.focusTask) {
      await nextTick();
      document.querySelector(`[data-testid="approval-${CSS.escape(props.focusTask)}"]`)?.scrollIntoView?.({ block: "center" });
    }
  } catch (e) {
    error.value = e.message || "Failed to load approvals";
  }
}

async function decide(a, approved) {
  busy.value = a.taskId;
  error.value = "";
  stepUp.value = null;
  try {
    await decideApproval(a.taskId, approved, a.argsDigest);
    approvals.value = approvals.value.filter((x) => x.taskId !== a.taskId);
  } catch (e) {
    if (isStepUpRequired(e)) {
      stepUp.value = { taskId: a.taskId, acr: e.data.acr ?? "" };
      error.value = "This approval needs a recent multi-factor sign-in.";
    } else {
      error.value = e.message || "Decision failed";
    }
  } finally {
    busy.value = "";
  }
}

async function verifyAndApprove(a) {
  try {
    await stepUpSignin(stepUp.value?.acr);
  } catch (e) {
    error.value = e.message || "Sign-in failed";
    return;
  }
  await decide(a, true);
}

onMounted(load);
</script>

<template>
  <section v-if="approvals.length || error" class="flex flex-col gap-3" data-testid="pending-approvals">
    <h3 class="text-sm font-semibold text-highlighted">Pending approvals</h3>
    <p v-if="error" class="text-sm text-error" role="alert">{{ error }}</p>
    <ul class="flex flex-col gap-2">
      <li
        v-for="a in approvals"
        :key="a.taskId"
        class="flex flex-col gap-3 p-4 rounded-lg border border-default bg-(--bg-elevated)"
        :class="{ 'pa-focus ring-2 ring-primary': a.taskId === focusTask }"
        :data-testid="`approval-${a.taskId}`"
        :aria-current="a.taskId === focusTask ? 'true' : undefined"
      >
        <div class="flex flex-wrap items-center gap-2 text-sm text-muted">
          <span>{{ a.requesterId }}</span>
          <UBadge v-if="a.stepUp" color="warning">STEP-UP</UBadge>
          <span>{{ a.approvals }} of {{ a.requiresN }} approvals</span>
        </div>
        <div v-for="s in a.steps" :key="s.seq" class="flex flex-col gap-1 text-sm">
          <code>{{ s.toolId }}</code>
          <ArgsView :args="s.args ?? null" />
        </div>
        <div class="flex flex-wrap justify-end gap-2">
          <UButton
            size="sm"
            v-if="stepUp?.taskId === a.taskId"
            :disabled="busy === a.taskId"
            :data-testid="`approval-step-up-${a.taskId}`"
            @click="verifyAndApprove(a)"
          >
            Verify sign-in and approve
          </UButton>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            :disabled="busy === a.taskId"
            data-action="deny"
            @click="decide(a, false)"
          >
            Deny
          </UButton>
          <UButton size="sm" :disabled="busy === a.taskId" data-action="approve" @click="decide(a, true)">
            Approve
          </UButton>
        </div>
      </li>
    </ul>
  </section>
</template>
