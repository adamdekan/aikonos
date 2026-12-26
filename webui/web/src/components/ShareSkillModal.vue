<script setup>
// Personal skills — Share modal.
// Reuses the shared delegation discovery store (users + groups, same dataset
// PublishWorkflowDialog/Composer's @-mention palette use) and the pick →
// confirm flow Chat.vue's delegate modal follows, but inline in one dialog
// instead of Composer-draft + separate confirm modal — there is no draft text
// here, only a target to pick and confirm.
import { ref, computed, watch } from "vue";
import { storeToRefs } from "pinia";
import Modal from "./ui/Modal.vue";
import ErrorBanner from "./ui/ErrorBanner.vue";
import { useDiscoveryStore } from "../store/discovery.js";
import { shareSkill } from "../api/skills.js";

const props = defineProps({
  skillName: { type: String, default: "" },
  visible: { type: Boolean, default: false },
});

const emit = defineEmits(["close", "shared"]);

const discoveryStore = useDiscoveryStore();
const { delegatableUsers, delegatableGroups, loading, errors } = storeToRefs(discoveryStore);
const targetsError = computed(() => errors.value.delegatableUsers || errors.value.delegatableGroups);

// step: "pick" (choose a user/group) → "confirm" (verify target) → "result"
// (share sent — success text + group skip-report, if any).
const step = ref("pick");
const query = ref("");
const target = ref(null); // { kind: "user", userId, displayName } | { kind: "group", groupId, displayName, memberCount }
const submitting = ref(false);
const submitError = ref("");
const skippedCount = ref(0);

// Refresh discovery + reset all local state on every open (PublishWorkflowDialog
// precedent) — a stale pick from a previous open must
// never survive into this one.
watch(
  () => props.visible,
  (val) => {
    if (!val) return;
    discoveryStore.refresh();
    step.value = "pick";
    query.value = "";
    target.value = null;
    submitError.value = "";
    skippedCount.value = 0;
  },
  { immediate: true },
);

const filteredTargets = computed(() => {
  const q = query.value.trim().toLowerCase();
  const users = delegatableUsers.value.map((u) => ({ kind: "user", userId: u.userId, displayName: u.displayName }));
  const groups = delegatableGroups.value.map((g) => ({
    kind: "group",
    groupId: g.groupId,
    displayName: g.displayName,
    memberCount: g.memberCount,
  }));
  const all = [...users, ...groups];
  if (!q) return all;
  return all.filter((item) => item.displayName.toLowerCase().includes(q));
});

function selectTarget(item) {
  target.value = item;
  step.value = "confirm";
  submitError.value = "";
}

function backToPick() {
  step.value = "pick";
  target.value = null;
}

async function submit() {
  if (!target.value || submitting.value) return;
  submitting.value = true;
  submitError.value = "";
  try {
    const recipient =
      target.value.kind === "group" ? { group_id: target.value.groupId } : { user_id: target.value.userId };
    const resp = await shareSkill(props.skillName, recipient);
    skippedCount.value = (resp.skippedUserIds ?? []).length;
    step.value = "result";
    emit("shared", resp);
  } catch (e) {
    submitError.value = e.message || "Share failed";
  } finally {
    submitting.value = false;
  }
}

function close() {
  emit("close");
}
</script>

<template>
  <Modal
    data-testid="share-modal"
    :open="visible"
    :title="`Share &quot;${skillName}&quot;`"
    :dismissible="!submitting"
    @close="close"
  >
    <template v-if="step === 'pick'">
      <UInput
        v-model="query"
        icon="i-lucide-search"
        class="w-full"
        data-testid="share-search"
        placeholder="Search people or groups…"
        aria-label="Search people or groups"
      />
      <ErrorBanner v-if="targetsError" :message="targetsError" />
      <p v-else-if="loading" class="text-sm text-muted">Loading…</p>
      <ul v-else class="flex max-h-72 flex-col gap-0.5 overflow-y-auto" data-testid="share-target-list">
        <li
          v-for="item in filteredTargets"
          :key="item.kind === 'group' ? `g:${item.groupId}` : `u:${item.userId}`"
        >
          <UButton
            color="neutral"
            variant="ghost"
            class="w-full justify-start"
            :icon="item.kind === 'group' ? 'i-lucide-users' : 'i-lucide-user'"
            :data-testid="`share-target-${item.kind === 'group' ? item.groupId : item.userId}`"
            @click="selectTarget(item)"
          >
            <span class="truncate">{{ item.displayName }}</span>
            <UBadge v-if="item.kind === 'group'" class="ms-auto">group · {{ item.memberCount }}</UBadge>
          </UButton>
        </li>
      </ul>
      <p v-if="!loading && !targetsError && filteredTargets.length === 0" class="text-sm text-muted">
        No matches.
      </p>
    </template>
    <template v-else-if="step === 'confirm'">
      <div class="text-sm">
        Share <strong>{{ skillName }}</strong> with
        <template v-if="target.kind === 'group'">
          group <strong>{{ target.displayName }}</strong> ({{ target.memberCount }} people)?
        </template>
        <template v-else>
          <strong>{{ target.displayName }}</strong
          >?
        </template>
      </div>
      <p v-if="target.kind === 'group'" class="text-sm text-muted">
        Only members holding this skill's grant will receive it — others are reported after sending.
      </p>
      <p v-if="submitError" class="text-sm text-error" role="alert" data-testid="share-error">
        {{ submitError }}
      </p>
    </template>
    <template v-else>
      <p class="text-sm" data-testid="share-success">
        Shared <strong>{{ skillName }}</strong> with <strong>{{ target.displayName }}</strong>.
      </p>
      <p
        v-if="target.kind === 'group' && skippedCount > 0"
        class="text-sm text-muted"
        data-testid="share-skip-report"
      >
        {{ skippedCount }} member{{ skippedCount === 1 ? "" : "s" }} skipped — lack the skill.
      </p>
    </template>
    <template #footer>
      <UButton v-if="step === 'pick'" color="neutral" variant="ghost" data-testid="share-cancel-btn" label="Cancel" @click="close" />
      <template v-else-if="step === 'confirm'">
        <UButton
          color="neutral"
          variant="ghost"
          :disabled="submitting"
          data-testid="share-back-btn"
          label="Back"
          @click="backToPick"
        />
        <UButton
          :loading="submitting"
          data-testid="share-confirm-btn"
          :label="submitting ? 'Sharing…' : 'Share'"
          @click="submit"
        />
      </template>
      <UButton v-else data-testid="share-done-btn" label="Done" @click="close" />
    </template>
  </Modal>
</template>
