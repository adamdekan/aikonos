<script setup>
import PageShell from "../components/ui/PageShell.vue";
// Personal skills — Skills view.
// My skills: owner-managed rows (Share/Delete/Import). Granted skills: the
// read-only admin-bundle half of GET /skills — no share/edit/delete, ever.
// A 403 (no skill:personal-skills grant) is not an error: the nav entry stays
// (per spec), and this view renders an informative no-access panel instead.
import { computed, onMounted, ref } from "vue";
import FileButton from "../components/ui/FileButton.vue";
import ConfirmDialog from "../components/ui/ConfirmDialog.vue";
import ErrorBanner from "../components/ui/ErrorBanner.vue";
import ShareSkillModal from "../components/ShareSkillModal.vue";
import { useToast } from "../components/ui/useToast.js";
import { listSkills, importSkill, deleteSkill } from "../api/skills.js";
import { accountBlocked } from "../api/client.js";

const { push: toast } = useToast();

const skills = ref([]);
const granted = ref([]);
const grantedUnavailable = ref(false);
const forbidden = ref(false);
const loading = ref(false);
const error = ref("");

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const data = await listSkills();
    if (data.forbidden) {
      forbidden.value = true;
      skills.value = [];
      granted.value = [];
      return;
    }
    forbidden.value = false;
    skills.value = data.skills ?? [];
    granted.value = data.granted ?? [];
    grantedUnavailable.value = data.grantedUnavailable ?? false;
  } catch (e) {
    error.value = e.message || "Failed to load skills";
  } finally {
    loading.value = false;
  }
}

onMounted(load);

// ── name filter (Workflows.vue/Files.vue precedent: case-insensitive plain
// substring, name-only) — applies to both sections. ────────────────────────
const nameFilter = ref("");

function matchesFilter(name) {
  const q = nameFilter.value.trim().toLowerCase();
  return !q || (name ?? "").toLowerCase().includes(q);
}

const filteredSkills = computed(() => skills.value.filter((s) => matchesFilter(s.name)));
const filteredGranted = computed(() => granted.value.filter((g) => matchesFilter(g.name)));

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Import ─────────────────────────────────────────────────────────────────
const importing = ref(false);
const importError = ref("");
// Set only on a 409 name conflict — the gateway import route has no rename-
// on-import override, so there is nothing to "retry": this is informational,
// pointing the user at the free name the broker would install under instead.
const importConflict = ref(null);

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

function isZipBuffer(buf) {
  const sig = new Uint8Array(buf.slice(0, 4));
  return ZIP_MAGIC.every((b, i) => sig[i] === b);
}

// FileReader, not file.arrayBuffer() — mirrors SkillBundles.vue's onFileChange
// (jsdom's File/Blob has no .arrayBuffer(), only FileReader is polyfilled).
function readAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = (e) => resolve(e.target.result);
    fr.onerror = reject;
    fr.readAsArrayBuffer(file);
  });
}

// Exposed for testing (Files.vue's handleFileUpload precedent) — accepts a
// File object directly, so tests never need to fake a DOM change event.
async function importFile(file) {
  importing.value = true;
  importError.value = "";
  importConflict.value = null;
  try {
    const buf = await readAsArrayBuffer(file);
    if (isZipBuffer(buf)) {
      await importSkill(buf, "application/zip");
    } else {
      await importSkill(new TextDecoder("utf-8").decode(buf), "text/markdown");
    }
    toast("ok", "Skill imported.");
    await load();
  } catch (e) {
    if (e.data?.suggested_name) {
      importConflict.value = { message: e.message, suggestedName: e.data.suggested_name };
    } else {
      importError.value = e.message || "Import failed";
    }
  } finally {
    importing.value = false;
  }
}

function onImportFileChange(e) {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (file) importFile(file);
}

// ── Delete confirm ─────────────────────────────────────────────────────────
const deleteTarget = ref(null);
const deletePending = ref(false);

function openDeleteConfirm(skill) {
  deleteTarget.value = skill;
}

function closeDeleteConfirm() {
  if (deletePending.value) return;
  deleteTarget.value = null;
}

async function confirmDelete() {
  if (!deleteTarget.value) return;
  deletePending.value = true;
  try {
    await deleteSkill(deleteTarget.value.name);
    toast("ok", `Skill "${deleteTarget.value.name}" deleted.`);
    deleteTarget.value = null;
    await load();
  } catch (e) {
    toast("error", e.message || "Failed to delete skill");
  } finally {
    deletePending.value = false;
  }
}

// ── Share modal ────────────────────────────────────────────────────────────
const shareTarget = ref(null);
const shareVisible = ref(false);

function openShare(skill) {
  shareTarget.value = skill;
  shareVisible.value = true;
}

function closeShare() {
  shareVisible.value = false;
  shareTarget.value = null;
}

// ── Granted detail (body is already in the list payload — no extra fetch) ──
const expandedGrantedId = ref(null);

function toggleGrantedDetail(id) {
  expandedGrantedId.value = expandedGrantedId.value === id ? null : id;
}

defineExpose({ deleteTarget, importFile });
</script>

<template>
  <PageShell title="Skills" icon="i-lucide-book-open">
    <ErrorBanner v-if="error" :message="error" />
    <!-- A blocked account gets the global banner (App.vue), not a grant hint. -->
    <template v-if="accountBlocked" />
    <UEmpty
      v-else-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You do not have access to personal skills. Ask an admin to grant skill:personal-skills."
    />
    <template v-else>
      <UInput
        v-if="skills.length > 0 || granted.length > 0"
        v-model="nameFilter"
        icon="i-lucide-search"
        class="w-full sm:w-64"
        data-testid="skill-filter-input"
        placeholder="Filter skills by name…"
        aria-label="Filter skills by name"
      />
      <div
        v-if="loading && skills.length === 0 && granted.length === 0"
        class="py-8 text-center text-sm text-muted"
        data-testid="loading"
      >
        Loading…
      </div>
      <!-- My skills -->
      <section class="flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2">
          <h3 class="text-sm font-semibold text-highlighted">My skills</h3>
          <FileButton
            color="neutral"
            variant="outline"
            size="sm"
            :label="importing ? 'Importing…' : 'Import'"
            accept=".zip,.skill,.md"
            data-testid="import-input"
            :loading="importing"
            @change="onImportFileChange"
          />
        </div>
        <p v-if="importError" class="text-sm text-error" role="alert" data-testid="import-error">
          {{ importError }}
        </p>
        <p v-if="importConflict" class="text-sm text-error" role="alert" data-testid="import-conflict">
          {{ importConflict.message }} Suggested name: "{{ importConflict.suggestedName }}" (rename inside the
          bundle and re-import to use it).
        </p>
        <ul v-if="filteredSkills.length > 0" class="flex flex-col gap-2">
          <li
            v-for="s in filteredSkills"
            :key="s.name"
            class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center rounded-lg border border-default bg-(--bg-elevated)"
            data-testid="skill-row"
          >
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm font-medium text-highlighted">{{ s.name }}</div>
              <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                <UBadge :color="s.valid ? 'success' : 'error'" data-testid="skill-status">
                  {{ s.valid ? "valid" : "invalid" }}
                </UBadge>
                <span v-if="!s.valid && s.warning" class="text-xs text-warning" data-testid="skill-warning">
                  {{ s.warning }}
                </span>
                <UBadge>{{ formatSize(s.sizeBytes) }}</UBadge>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2 sm:justify-end">
              <UButton
                color="neutral"
                variant="outline"
                size="sm"
                data-testid="btn-share"
                @click="openShare(s)"
              >
                Share
              </UButton>
              <UButton
                color="error"
                variant="soft"
                size="sm"
                data-testid="btn-delete"
                @click="openDeleteConfirm(s)"
              >
                Delete
              </UButton>
            </div>
          </li>
        </ul>
        <div v-else-if="!loading" class="py-8 text-center text-sm text-muted" data-testid="empty-my-skills">
          No skills yet. Author a SKILL.md under Skills/&lt;name&gt;/ or import a bundle above.
        </div>
      </section>
      <!-- Granted skills (read-only) -->
      <section v-if="granted.length > 0 || grantedUnavailable" class="flex flex-col gap-3">
        <h3 class="text-sm font-semibold text-highlighted">Granted skills</h3>
        <ErrorBanner
          v-if="grantedUnavailable"
          message="Granted skills are temporarily unavailable."
          data-testid="granted-unavailable"
        />
        <ul v-if="filteredGranted.length > 0" class="flex flex-col gap-2">
          <li v-for="g in filteredGranted" :key="g.id" data-testid="granted-row">
            <div
              class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center rounded-lg border border-default bg-(--bg-elevated)"
            >
              <div class="min-w-0 flex-1">
                <div class="truncate text-sm font-medium text-highlighted">{{ g.name }}</div>
                <div class="mt-1 text-sm text-muted">{{ g.description }}</div>
              </div>
              <div class="flex flex-wrap items-center gap-2 sm:justify-end">
                <UButton
                  color="neutral"
                  variant="outline"
                  size="sm"
                  data-testid="btn-view-granted"
                  @click="toggleGrantedDetail(g.id)"
                >
                  {{ expandedGrantedId === g.id ? "Hide" : "View" }}
                </UButton>
              </div>
            </div>
            <pre
              v-if="expandedGrantedId === g.id"
              class="mt-2 overflow-x-auto rounded-lg border border-default bg-muted p-3 font-mono text-xs whitespace-pre-wrap"
              data-testid="granted-detail"
              >{{ g.body }}</pre>
          </li>
        </ul>
      </section>
      <div
        v-if="
          !loading &&
          (skills.length > 0 || granted.length > 0) &&
          filteredSkills.length === 0 &&
          filteredGranted.length === 0
        "
        class="py-8 text-center text-sm text-muted"
        data-testid="no-matches"
      >
        No skills match "{{ nameFilter }}".
      </div>
    </template>
    <ShareSkillModal :skill-name="shareTarget?.name ?? ''" :visible="shareVisible" @close="closeShare" />
    <ConfirmDialog
      :open="!!deleteTarget"
      title="Delete skill"
      :pending="deletePending"
      confirm-testid="btn-delete-confirm"
      data-testid="delete-confirm"
      @confirm="confirmDelete"
      @close="closeDeleteConfirm"
    >
      <p v-if="deleteTarget" class="text-sm">
        Delete <strong>{{ deleteTarget.name }}</strong>? This removes the whole Skills/{{
          deleteTarget.name
        }}/ folder and cannot be undone.
      </p>
    </ConfirmDialog>
  </PageShell>
</template>
