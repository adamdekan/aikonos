<script setup>
import DataTable from "../../components/ui/DataTable.vue";
import FileButton from "../../components/ui/FileButton.vue";
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import {
  listSkillBundles,
  uploadSkillBundle,
  updateSkillBundle,
  deleteSkillBundle,
  grantSkillBundle,
} from "../../api/admin.js";
import { useToast } from "../../components/ui/useToast.js";

const { push: toast } = useToast();

// ── data ──────────────────────────────────────────────────────────────────────

const bundles    = ref([]);
const loading    = ref(false);
const error      = ref("");
const forbidden  = ref(false);

// ── upload / edit ─────────────────────────────────────────────────────────────

const uploadContent  = ref("");
const uploading      = ref(false);

// edit mode — null means create mode; set to the bundle id being edited
const editingId      = ref(null);

// comma-separated keywords text for the bundle being edited; empty = clears keywords
const editKeywords   = ref("");

function parseKeywords(text) {
  return text.split(",").map((k) => k.trim()).filter(Boolean);
}

function buildSkillMd(bundle) {
  const tools = (bundle.allowedTools ?? []).map((t) => `  - ${t}`).join("\n");
  const toolsSection = tools ? `\nallowed-tools:\n${tools}` : "";
  const disableFlag = bundle.disableModelInvocation
    ? "\ndisable-model-invocation: true"
    : "";
  const forkFlag = bundle.contextFork ? "\ncontext: fork" : "";
  // JSON.stringify produces a valid double-quoted YAML scalar — safe for values
  // containing colons, leading hashes, or embedded quotes.
  const name = JSON.stringify(bundle.name ?? "");
  const desc = JSON.stringify(bundle.description ?? "");
  return `---\nname: ${name}\ndescription: ${desc}${toolsSection}${disableFlag}${forkFlag}\n---\n${bundle.body ?? ""}`;
}

function doEdit(bundle) {
  editingId.value    = bundle.id;
  uploadContent.value = buildSkillMd(bundle);
  editKeywords.value  = (bundle.keywords ?? []).join(", ");
}

function cancelEdit() {
  editingId.value    = null;
  uploadContent.value = "";
  editKeywords.value  = "";
}

// ── grant per-bundle ──────────────────────────────────────────────────────────

// Map of bundleId → group name string (the input value)
const grantGroup = ref({});
const granting   = ref({});

// ── load ──────────────────────────────────────────────────────────────────────

async function load() {
  loading.value  = true;
  error.value    = "";
  forbidden.value = false;
  try {
    const resp = await listSkillBundles();
    if (resp.forbidden) { forbidden.value = true; return; }
    bundles.value = resp.bundles ?? [];
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

// ── upload / update handler ───────────────────────────────────────────────────

async function doUpload() {
  const content = uploadContent.value.trim();
  if (!content) return;
  uploading.value = true;
  error.value = "";
  try {
    if (editingId.value) {
      await updateSkillBundle(editingId.value, content, "text/markdown", parseKeywords(editKeywords.value));
      editingId.value = null;
      toast("ok", "Skill bundle updated.");
    } else {
      await uploadSkillBundle(content, "text/markdown");
      toast("ok", "Skill bundle uploaded.");
    }
    uploadContent.value = "";
    editKeywords.value = "";
    await load();
  } catch (e) {
    error.value = e.message;
  } finally {
    uploading.value = false;
  }
}

// ── file picker handler ───────────────────────────────────────────────────────

async function onFileChange(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  uploading.value = true;
  error.value = "";

  try {
    const buf = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = (e) => resolve(e.target.result);
      fr.onerror = reject;
      fr.readAsArrayBuffer(file);
    });

    // File upload is the bundle path: a .skill/.zip is a binary archive sent as
    // application/zip (the gateway routes that Content-Type to the zip parser).
    // It is intentionally separate from the textarea, which is the copy-paste
    // path for bare SKILL.md text (text/markdown). The file's bytes never enter
    // the textarea — that is what produced the garbled binary previously.
    //
    // Guard with the zip magic (PK\x03\x04): a non-zip file picked here is a
    // mistake (likely a bare SKILL.md), so point the user at the paste box
    // rather than uploading bytes the zip parser will reject.
    const sig = new Uint8Array(buf.slice(0, 4));
    const isZip =
      sig[0] === 0x50 && sig[1] === 0x4b && sig[2] === 0x03 && sig[3] === 0x04;
    if (!isZip) {
      event.target.value = "";
      throw new Error(
        "Not a .skill/.zip bundle. To upload a plain SKILL.md, paste its text into the box above instead.",
      );
    }

    if (editingId.value) {
      await updateSkillBundle(editingId.value, buf, "application/zip", parseKeywords(editKeywords.value));
      editingId.value = null;
      toast("ok", "Skill bundle updated.");
    } else {
      await uploadSkillBundle(buf, "application/zip");
      toast("ok", "Skill bundle uploaded.");
    }
    event.target.value = "";
    editKeywords.value = "";
    await load();
  } catch (e) {
    error.value = e.message;
  } finally {
    uploading.value = false;
  }
}

// ── delete handler ────────────────────────────────────────────────────────────

async function doDelete(bundle) {
  if (!confirm(`Delete skill bundle "${bundle.name}"? This cannot be undone.`)) return;
  error.value = "";
  try {
    await deleteSkillBundle(bundle.id);
    toast("ok", `Bundle "${bundle.name}" deleted.`);
    await load();
  } catch (e) {
    error.value = e.message;
  }
}

// ── grant handler ─────────────────────────────────────────────────────────────

async function doGrant(bundle) {
  const group = (grantGroup.value[bundle.id] ?? "").trim();
  if (!group) return;
  granting.value = { ...granting.value, [bundle.id]: true };
  error.value = "";
  try {
    await grantSkillBundle(bundle.id, group);
    grantGroup.value = { ...grantGroup.value, [bundle.id]: "" };
    toast("ok", `Granted "${bundle.name}" to group:${group}.`);
  } catch (e) {
    error.value = e.message;
  } finally {
    granting.value = { ...granting.value, [bundle.id]: false };
  }
}

const BUNDLE_COLS = [
  { key: "name", label: "Name" },
  { key: "description", label: "Description" },
  { key: "files", label: "Files" },
  { key: "keywords", label: "Keywords" },
  { key: "flags", label: "Flags" },
  { key: "grant", label: "Grant to group" },
  { key: "_actions", label: "" },
];
</script>

<template>
  <PageShell title="Skills" icon="i-lucide-book-open">
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <template v-else>
      <!-- error banner -->
      <UAlert
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        v-if="error"
        data-testid="error-banner"
      >
        <template #description>{{ error }}</template>
      </UAlert>
      <!-- upload / edit panel -->
      <div class="flex flex-col gap-3 p-4 rounded-lg border border-default bg-(--bg-elevated)">
        <div data-testid="upload-panel-label" class="text-sm font-semibold text-highlighted">
          {{ editingId ? "Edit Skill Bundle" : "Upload SKILL.md" }}
        </div>
        <div class="text-xs text-muted">
          {{
            editingId
              ? "Edit the SKILL.md text below, or upload a .skill / .zip bundle to replace it."
              : "Paste SKILL.md text below, or upload a .skill / .zip bundle file."
          }}
        </div>
        <FileButton
          label="Choose bundle file"
          color="neutral"
          variant="outline"
          size="sm"
          data-testid="file-input"
          accept=".skill,.zip"
          :loading="uploading"
          @change="onFileChange"
        />
        <UTextarea
          class="w-full"
          v-model="uploadContent"
          data-testid="upload-input"
          aria-label="SKILL.md text"
          placeholder="---&#10;name: my-skill&#10;description: ...&#10;allowed-tools:&#10;  - web.fetch&#10;---&#10;# System prompt body"
          :rows="8"
          :disabled="uploading"
        />
        <template v-if="editingId">
          <div class="text-xs text-muted">
            Auto-load keywords (comma-separated). Empty clears keywords — the bundle never auto-loads.
          </div>
          <UInput
            v-model="editKeywords"
            data-testid="keywords-input"
            class="w-full sm:w-64"
            placeholder="billing, invoice, refund"
            :disabled="uploading"
          />
        </template>
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            size="sm"
            data-testid="upload-btn"
            :disabled="uploading || !uploadContent.trim()"
            @click="doUpload"
          >
            {{ uploading ? "Uploading…" : editingId ? "Save changes" : "Upload bundle" }}
          </UButton>
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            v-if="editingId"
            data-testid="cancel-edit-btn"
            :disabled="uploading"
            @click="cancelEdit"
          >
            Cancel
          </UButton>
        </div>
      </div>
      <!-- bundles table -->
      <div class="text-xs font-semibold text-muted">Bundles ({{ bundles.length }})</div>
      <div v-if="loading" class="px-2 py-4 text-sm text-muted">Loading…</div>
      <UEmpty
        v-else-if="!loading && bundles.length === 0"
        data-testid="empty-bundles"
        icon="i-lucide-book-open"
        description="No skill bundles uploaded yet."
      />
      <DataTable
        v-else
        :columns="BUNDLE_COLS"
        :rows="bundles"
        :row-attrs="{ 'data-testid': 'bundle-row' }"
      >
        <template #name="{ row: b }">
          <span class="font-mono text-xs wrap-break-word">{{ b.name }}</span>
        </template>
        <template #files="{ row: b }">
          <span class="files-cell tabular-nums">{{ b.filePaths?.length || "—" }}</span>
        </template>
        <template #keywords="{ row: b }">
          <div class="flex flex-wrap gap-1">
            <UBadge v-for="k in b.keywords" :key="k" variant="outline">{{ k }}</UBadge>
            <span v-if="!b.keywords?.length" class="text-dimmed">—</span>
          </div>
        </template>
        <template #flags="{ row: b }">
          <div class="flex flex-wrap gap-1">
            <UBadge v-if="b.disableModelInvocation">no-model-invoke</UBadge>
            <UBadge v-if="b.contextFork">context-fork</UBadge>
          </div>
        </template>
        <template #grant="{ row: b }">
          <div class="flex min-w-48 items-center gap-1.5">
            <UInput
              :model-value="grantGroup[b.id] ?? ''"
              size="sm"
              class="w-full"
              placeholder="group-name"
              :aria-label="`Grant ${b.name} to group`"
              :data-testid="`grant-group-${b.id}`"
              :disabled="granting[b.id]"
              @update:model-value="grantGroup[b.id] = $event"
            />
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :data-testid="`grant-btn-${b.id}`"
              :disabled="granting[b.id] || !(grantGroup[b.id] ?? '').trim()"
              label="Grant"
              @click="doGrant(b)"
            />
          </div>
        </template>
        <template #_actions="{ row: b }">
          <div class="flex justify-end gap-2">
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              :data-testid="`edit-${b.id}`"
              label="Edit"
              @click="doEdit(b)"
            />
            <UButton
              color="error"
              variant="soft"
              size="sm"
              :data-testid="`delete-${b.id}`"
              label="Delete"
              @click="doDelete(b)"
            />
          </div>
        </template>
      </DataTable>
    </template>
  </PageShell>
</template>
