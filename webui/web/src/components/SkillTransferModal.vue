<script setup>
// Personal skills — inbox transfer preview + accept modal. On open, fetches the
// preview and renders the FULL cross-user body as TEXT ({{ }} interpolation,
// never v-html — SKILL.md is untrusted, attacker-controlled markdown, same
// convention as MemorySettings.vue's concept body) plus the file manifest and
// any injection flags, displayed loud so the accept decision is informed.
import { computed, ref, watch } from "vue";
import Modal from "./ui/Modal.vue";
import ErrorBanner from "./ui/ErrorBanner.vue";
import { getSkillTransferPreview, acceptSkillTransfer } from "../api/skills.js";

const props = defineProps({
  envelopeId: { type: String, default: "" },
  fromDisplayName: { type: String, default: "" },
  visible: { type: Boolean, default: false },
});

const emit = defineEmits(["close", "accepted"]);

const loading = ref(false);
const loadError = ref("");
const forbidden = ref(false);
const preview = ref(null); // { skillName, fromUserId, body, manifest, flags, contentHash, conflict }

const mode = ref("rename"); // "rename" | "replace" — replace only ever offered on a conflict.
const modeItems = computed(() => [
  { label: "Rename", value: "rename" },
  ...(preview.value?.conflict ? [{ label: "Replace", value: "replace" }] : []),
]);
const nameOverride = ref("");
const submitting = ref(false);
const submitError = ref("");

async function load() {
  loading.value = true;
  loadError.value = "";
  forbidden.value = false;
  preview.value = null;
  try {
    const data = await getSkillTransferPreview(props.envelopeId);
    if (data.forbidden) {
      forbidden.value = true;
      return;
    }
    preview.value = data;
    mode.value = "rename";
    // ponytail: the preview RPC reports only a conflict boolean, not the
    // recipient's actual free name — this is a client-side guess the user can
    // edit, not the broker's authority (AcceptSkillTransfer computes the real
    // first-free-<name>-N if left blank). Upgrade path: have the preview RPC
    // return a suggested name if a bad guess ever bites in practice.
    nameOverride.value = data.conflict ? `${data.skillName}-2` : "";
  } catch (e) {
    loadError.value = e.message || "Failed to load transfer preview";
  } finally {
    loading.value = false;
  }
}

// Reset + refetch on every open (ShareSkillModal precedent) — a stale preview
// or pick from a previous envelope must never survive into this one.
watch(
  () => props.visible,
  (val) => {
    if (!val) return;
    submitError.value = "";
    submitting.value = false;
    load();
  },
  { immediate: true },
);

const senderLabel = computed(() => props.fromDisplayName || preview.value?.fromUserId || "");

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function confirm() {
  if (submitting.value || !preview.value) return;
  submitting.value = true;
  submitError.value = "";
  try {
    const body =
      mode.value === "replace"
        ? { mode: "replace" }
        : preview.value.conflict
          ? { mode: "rename", name_override: nameOverride.value.trim() }
          : { mode: "rename" };
    await acceptSkillTransfer(props.envelopeId, body);
    emit("accepted");
  } catch (e) {
    submitError.value = e.message || "Accept failed";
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
    data-testid="skill-transfer-modal"
    size="wide"
    title="Skill transfer"
    :open="visible"
    :dismissible="!submitting"
    @close="close"
  >
    <p v-if="loading" class="text-sm text-muted">Loading…</p>
    <ErrorBanner v-else-if="loadError" :message="loadError">
      <template #action>
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          data-testid="transfer-retry"
          label="Retry"
          @click="load"
        />
      </template>
    </ErrorBanner>
    <p v-else-if="forbidden" class="text-sm text-muted" data-testid="transfer-forbidden">
      You do not have access to this transfer.
    </p>
    <template v-else-if="preview">
      <p class="text-sm" data-testid="transfer-sender">
        From <strong>{{ senderLabel }}</strong> — <strong>{{ preview.skillName }}</strong>
      </p>
      <UAlert
        v-if="preview.flags?.length"
        color="error"
        variant="subtle"
        icon="i-lucide-triangle-alert"
        role="alert"
        title="Flagged content — review before accepting"
        data-testid="transfer-flags-warning"
      >
        <template #description>
          <ul class="list-disc ps-4">
            <li v-for="f in preview.flags" :key="f">{{ f }}</li>
          </ul>
        </template>
      </UAlert>
      <section class="flex flex-col gap-1.5">
        <h3 class="text-sm font-semibold">Body</h3>
        <pre
          class="max-h-72 overflow-auto rounded-md border border-default bg-default p-3 font-mono text-xs whitespace-pre-wrap"
          data-testid="transfer-body"
          >{{ preview.body }}</pre>
      </section>
      <section class="flex flex-col gap-1.5">
        <h3 class="text-sm font-semibold">Files</h3>
        <ul
          class="divide-y divide-default rounded-md border border-default text-xs"
          data-testid="transfer-manifest"
        >
          <li v-for="f in preview.manifest" :key="f.path" class="flex justify-between gap-3 px-3 py-1.5">
            <span class="font-mono break-all">{{ f.path }}</span>
            <span class="shrink-0 text-muted tabular-nums">{{ formatSize(f.size) }}</span>
          </li>
        </ul>
      </section>
      <section class="flex flex-col gap-2">
        <h3 class="text-sm font-semibold">Accept as</h3>
        <URadioGroup v-model="mode" :items="modeItems" aria-label="Accept as">
          <template #label="{ item }">
            <span :data-testid="`transfer-mode-${item.value}`">{{ item.label }}</span>
          </template>
        </URadioGroup>
        <UInput
          v-if="mode === 'rename' && preview.conflict"
          v-model="nameOverride"
          class="w-full"
          data-testid="transfer-name-input"
          placeholder="New name"
          aria-label="New name"
        />
        <UAlert
          v-if="mode === 'replace'"
          color="error"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          data-testid="transfer-replace-hint"
          :description="`This deletes your existing Skills/${preview.skillName}/ and replaces it with the transferred version. This cannot be undone.`"
        />
      </section>
      <p v-if="submitError" class="text-sm text-error" role="alert" data-testid="transfer-error">
        {{ submitError }}
      </p>
    </template>
    <template #footer>
      <UButton
        color="neutral"
        variant="ghost"
        :disabled="submitting"
        data-testid="transfer-cancel-btn"
        label="Cancel"
        @click="close"
      />
      <UButton
        v-if="preview"
        :color="mode === 'replace' ? 'error' : 'primary'"
        :loading="submitting"
        data-testid="transfer-confirm-btn"
        :label="submitting ? 'Working…' : mode === 'replace' ? 'Replace' : 'Accept'"
        @click="confirm"
      />
    </template>
  </Modal>
</template>
