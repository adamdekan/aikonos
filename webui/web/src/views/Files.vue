<script setup>
import PageShell from "../components/ui/PageShell.vue";
import { ref, computed, onMounted } from "vue";
import { storeToRefs } from "pinia";
import FileButton from "../components/ui/FileButton.vue";
import ConfirmDialog from "../components/ui/ConfirmDialog.vue";

import ErrorBanner from "../components/ui/ErrorBanner.vue";
import { listFiles, uploadFile, downloadFile, deleteFile, moveFile, createDir } from "../api/files.js";
import { fileToBase64 } from "../lib/base64.js";
import { useWorkspaceStore } from "../store/workspace.js";

// Active-backend indicator + reconnect banner — read-only display over the workspace store; the broker routes File
// explorer/upload/mutation calls transparently by the caller's pref, so no
// listing/mutation logic below needs to change.
const workspaceStore = useWorkspaceStore();
const {
  backend: wsBackend,
  onedriveFolderPath: wsFolderPath,
  onedriveStatus: wsStatus,
  loaded: wsLoaded,
} = storeToRefs(workspaceStore);

const backendLabel = computed(() =>
  wsBackend.value === "onedrive" ? `OneDrive · /${wsFolderPath.value}` : "Local workspace",
);

const showReconnectBanner = computed(
  () => wsBackend.value === "onedrive" && wsStatus.value === "reconnect_needed",
);

const entries = ref([]);
const cwd = ref("");
const error = ref("");
const dragActive = ref(false);
const loading = ref(true);
const pendingDelete = ref(null);

// Mirrors the broker's workspacefs cap (broker/internal/workspacefs/store.go MaxFileBytes).
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const newFolderOpen = ref(false);
const newFolderName = ref("");
const renamingPath = ref(null);
const renameName = ref("");

// Belt-and-suspenders: hide any path whose segment starts with "." even if the gateway
// ever returns one (gateway already excludes dot-prefixed paths by default).
function isHidden(path) {
  return path.split("/").some(seg => seg.startsWith("."));
}

function basename(path) {
  return path.split("/").pop();
}

function cwdJoin(name) {
  return cwd.value ? `${cwd.value}/${name}` : name;
}

// entries already holds only cwd's immediate children (fetched per-directory —
// see load()), so no path-prefix filtering step is needed anymore.
const visibleEntries = computed(() => entries.value.filter(f => !isHidden(f.path)));

// F63: case-insensitive plain substring over this directory's entries only
// (no include/-exclude grammar — recorded decision). Cleared on navigation —
// see openFolder/goToCrumb.
const folderFilter = ref("");

const currentEntries = computed(() => {
  const q = folderFilter.value.trim().toLowerCase();
  const matched = q
    ? visibleEntries.value.filter(f => basename(f.path).toLowerCase().includes(q))
    : visibleEntries.value;
  return [...matched].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.path.localeCompare(b.path);
  });
});

const breadcrumbs = computed(() => {
  const segs = cwd.value ? cwd.value.split("/") : [];
  const crumbs = [{ label: "Files", path: "" }];
  let acc = "";
  for (const seg of segs) {
    acc = acc ? `${acc}/${seg}` : seg;
    crumbs.push({ label: seg, path: acc });
  }
  return crumbs;
});

function fileIcon(f) {
  return f.isDir ? "i-lucide-folder" : "i-lucide-file";
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Fetches dir's immediate children only (shallow, non-recursive) and replaces
// entries wholesale — entries always holds exactly the currently-viewed dir's
// children, never the whole tree. "" (workspace root) is sent as "." because an
// empty path means "full legacy recursive listing" server-side (wire-compat
// invariant), not "shallow root".
async function load(dir = cwd.value) {
  error.value = "";
  try {
    const data = await listFiles({ dir: dir || ".", recursive: false });
    entries.value = data.files ?? [];
  } catch (e) {
    error.value = e.message || "Failed to load files";
  } finally {
    loading.value = false;
  }
}

// Best-effort refetch of the current dir used to recover from a failed mutation,
// without touching `error` (the caller has already set the user-facing message).
async function refetchCwd() {
  try {
    const data = await listFiles({ dir: cwd.value || ".", recursive: false });
    entries.value = data.files ?? [];
  } catch {
    // Recovery is best-effort; the mutation's own error stays on screen.
  }
}

// Replaces the entry at `path` with `patch` (or appends it if new). entries is
// scoped to cwd's children, so this only ever matches/appends within cwd.
function upsertEntry(path, patch) {
  const idx = entries.value.findIndex(f => f.path === path);
  if (idx === -1) {
    entries.value = [...entries.value, patch];
  } else {
    entries.value = entries.value.map((f, i) => (i === idx ? patch : f));
  }
}

// Rewrites `path` to `newPath` in place. Renaming only ever targets a same-dir
// name (see confirmRename's cwdJoin), and entries now holds only cwd's immediate
// children — a renamed folder's descendants live in a directory that isn't
// currently fetched, so there's nothing left here to reparent.
function reparentEntries(path, newPath, patch) {
  entries.value = entries.value.map(f => (f.path === path ? { ...f, ...patch, path: newPath } : f));
}

// Deletion is restricted to files and empty dirs (broker workspacefs), so `path`
// never has descendants among cwd's currently-loaded children either.
function removeEntry(path) {
  entries.value = entries.value.filter(f => f.path !== path);
}

async function openFolder(path) {
  // A folder filter rarely means the next folder too — clear it on navigation.
  folderFilter.value = "";
  cwd.value = path;
  await load(path);
}

async function goToCrumb(path) {
  folderFilter.value = "";
  cwd.value = path;
  await load(path);
}

// Exposed for testing — accepts a File object directly, uploads into the current dir.
async function handleFileUpload(file, targetDir = cwd.value) {
  error.value = "";
  if (file.size > MAX_UPLOAD_BYTES) {
    error.value = `${file.name} exceeds the 10 MiB upload limit`;
    return;
  }
  try {
    const base64 = await fileToBase64(file);
    const path = targetDir ? `${targetDir}/${file.name}` : file.name;
    const resp = await uploadFile(path, base64);
    upsertEntry(path, resp.file ?? { path, size: file.size, modified: null, isDir: false });
  } catch (e) {
    error.value = e.message || "Upload failed";
    await refetchCwd();
  }
}

function onFileInputChange(e) {
  const file = e.target.files?.[0];
  if (file) handleFileUpload(file);
  // Reset input so re-selecting the same file triggers change again.
  // Deliberately not awaiting handleFileUpload above: the reset must run
  // synchronously and not block on the network upload.
  e.target.value = "";
}

// Drag-drop batch upload: uploads each valid file directly (bypassing
// handleFileUpload's per-file local patch) and does ONE refetch of the target
// dir at the end, rather than N in-memory patches — a directory-scoped listing
// makes "just refetch the dir we changed" both cheap and simplest.
async function uploadFiles(fileList, targetDir) {
  const files = Array.from(fileList ?? []);
  const oversized = files.filter(f => f.size > MAX_UPLOAD_BYTES);
  const valid = files.filter(f => f.size <= MAX_UPLOAD_BYTES);
  for (const file of valid) {
    try {
      const base64 = await fileToBase64(file);
      const path = targetDir ? `${targetDir}/${file.name}` : file.name;
      await uploadFile(path, base64);
    } catch (e) {
      error.value = e.message || "Upload failed";
    }
  }
  if (valid.length > 0 && targetDir === cwd.value) {
    await refetchCwd();
  }
  // Set after all uploads finish so a later success in the same batch can't clear it.
  if (oversized.length > 0) {
    error.value = `${oversized.map(f => f.name).join(", ")} exceeds the 10 MiB upload limit`;
  }
}

function onDragOver(e) {
  e.preventDefault();
  dragActive.value = true;
}

function onDragLeave() {
  dragActive.value = false;
}

async function onDrop(e, targetDir = cwd.value) {
  e.preventDefault();
  dragActive.value = false;
  await uploadFiles(e.dataTransfer?.files, targetDir);
}

function openNewFolder() {
  newFolderOpen.value = true;
  newFolderName.value = "";
}

async function confirmNewFolder() {
  const name = newFolderName.value.trim();
  newFolderOpen.value = false;
  if (!name) return;
  error.value = "";
  const path = cwdJoin(name);
  try {
    await createDir(path);
    upsertEntry(path, { path, size: 0, modified: null, isDir: true });
  } catch (e) {
    error.value = e.message || "Create folder failed";
    await refetchCwd();
  }
}

function startRename(path) {
  renamingPath.value = path;
  renameName.value = basename(path);
}

async function confirmRename(path) {
  // Guards double-fire: blur fires after Enter (input unmounts) and after Esc
  // (which nulls renamingPath to cancel). Only the first call for a given path
  // proceeds; the trailing blur is a no-op — so Esc cancels cleanly and Enter
  // never renames twice.
  if (renamingPath.value !== path) return;
  const name = renameName.value.trim();
  renamingPath.value = null;
  if (!name || name === basename(path)) return;
  error.value = "";
  const newPath = cwdJoin(name);
  try {
    const resp = await moveFile(path, newPath);
    reparentEntries(path, newPath, resp.file ?? {});
  } catch (e) {
    error.value = e.message || "Rename failed";
    await refetchCwd();
  }
}

async function triggerDownload(path) {
  error.value = "";
  try {
    const data = await downloadFile(path);
    const bytes = atob(data.contentBase64 ?? "");
    const byteArr = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) byteArr[i] = bytes.charCodeAt(i);
    const blob = new Blob([byteArr], { type: data.mime || "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = path.split("/").pop();
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (e) {
    error.value = e.message || "Download failed";
  }
}

function requestDelete(path) {
  pendingDelete.value = path;
}

function cancelDelete() {
  pendingDelete.value = null;
}

async function confirmDelete() {
  const path = pendingDelete.value;
  if (!path) return;
  error.value = "";
  try {
    await deleteFile(path);
    removeEntry(path);
    pendingDelete.value = null;
  } catch (e) {
    error.value = e.message || "Delete failed";
    await refetchCwd();
  }
}

onMounted(() => {
  load();
  workspaceStore.load();
});

// Expose for test harness (handleFileUpload is called directly in tests).
defineExpose({ handleFileUpload });
</script>

<template>
  <PageShell title="Files" icon="i-lucide-folder">
    <template #badge>
      <UBadge v-if="wsLoaded" class="whitespace-nowrap max-sm:hidden" data-testid="backend-indicator">{{ backendLabel }}</UBadge>
    </template>
    <template #actions>
      <UButton
        color="neutral"
        variant="ghost"
        icon="i-lucide-plus"
        data-testid="new-folder-btn"
        @click="openNewFolder"
      >
        New folder
      </UButton>
      <FileButton label="Upload" @change="onFileInputChange" />
    </template>
    <div class="flex flex-wrap items-center gap-2">
      <nav class="flex min-w-0 flex-wrap items-center" aria-label="Folder path">
        <template v-for="(crumb, i) in breadcrumbs" :key="crumb.path">
          <UIcon v-if="i > 0" name="i-lucide-chevron-right" class="size-4 text-dimmed" />
          <UButton
            color="neutral"
            variant="link"
            size="sm"
            :class="i === breadcrumbs.length - 1 ? 'text-highlighted' : 'text-muted'"
            :aria-current="i === breadcrumbs.length - 1 ? 'location' : undefined"
            :data-testid="`breadcrumb-${i}`"
            :label="crumb.label"
            @click="goToCrumb(crumb.path)"
          />
        </template>
      </nav>
      <UInput
        v-model="folderFilter"
        icon="i-lucide-search"
        class="w-full sm:ms-auto sm:w-64"
        data-testid="folder-filter-input"
        placeholder="filter this folder…"
        aria-label="Filter files in this folder"
      />
    </div>
    <UInput
      v-if="newFolderOpen"
      v-model="newFolderName"
      icon="i-lucide-folder-plus"
      class="w-full sm:w-80"
      data-testid="new-folder-input"
      placeholder="Folder name, then Enter"
      aria-label="Folder name"
      autofocus
      @keyup.enter="confirmNewFolder"
      @keyup.esc="newFolderOpen = false"
    />
    <div v-if="showReconnectBanner" data-testid="reconnect-banner">
      <ErrorBanner
        message="OneDrive connection needs to be refreshed — it reconnects automatically on your next sign-in."
      />
    </div>
    <ErrorBanner v-if="error" :message="error" />
    <div
      :class="[
        'dropzone min-h-60 rounded-lg border transition-colors',
        dragActive
          ? 'drag-active border-dashed border-primary bg-primary/10'
          : 'border-default bg-(--bg-elevated)',
      ]"
      data-testid="dropzone"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop($event)"
    >
      <div
        v-if="loading"
        class="flex flex-col gap-2 p-3"
        role="status"
        aria-label="Loading"
        data-testid="loading"
      >
        <USkeleton v-for="n in 4" :key="n" class="h-9 w-full" />
      </div>
      <UEmpty
        v-else-if="currentEntries.length === 0 && !error"
        icon="i-lucide-folder-open"
        :description="
          folderFilter ? 'No files match.' : 'This folder is empty. Drop files here to upload them.'
        "
      />
      <ul v-else class="divide-y divide-default">
        <li
          v-for="f in currentEntries"
          :key="f.path"
          :class="[
            'flex min-h-12 items-center gap-1 px-2 py-1.5 hover:bg-elevated',
            f.isDir && 'cursor-pointer',
          ]"
          :data-testid="f.isDir ? 'folder-row' : 'file-row'"
          @click="f.isDir && renamingPath !== f.path ? openFolder(f.path) : null"
          @dragover.stop="f.isDir ? onDragOver($event) : null"
          @dragleave.stop="f.isDir ? onDragLeave() : null"
          @drop.stop="f.isDir ? onDrop($event, f.path) : null"
        >
          <UInput
            v-if="renamingPath === f.path"
            v-model="renameName"
            :icon="fileIcon(f)"
            class="w-full"
            data-testid="rename-input"
            aria-label="New name"
            autofocus
            @keyup.enter="confirmRename(f.path)"
            @keyup.esc="renamingPath = null"
            @blur="confirmRename(f.path)"
            @click.stop
          />
          <template v-else>
            <component
              :is="f.isDir ? 'button' : 'span'"
              :type="f.isDir ? 'button' : undefined"
              class="file-path-btn flex min-w-0 flex-1 items-center gap-2 px-1 text-start text-sm"
            >
              <UIcon
                :name="fileIcon(f)"
                :class="['size-4 shrink-0', f.isDir ? 'text-primary' : 'text-muted']"
              />
              <span class="truncate">{{ basename(f.path) }}</span>
            </component>
            <span v-if="!f.isDir" class="shrink-0 px-2 text-xs text-muted tabular-nums">{{
              formatSize(f.size)
            }}</span>
            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-lucide-pencil"
              title="Rename"
              :data-testid="`rename-btn-${f.path}`"
              :aria-label="`Rename ${f.path}`"
              @click.stop="startRename(f.path)"
            />
            <UButton
              v-if="!f.isDir"
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-lucide-download"
              title="Download"
              :data-testid="`download-${f.path}`"
              :aria-label="`Download ${f.path}`"
              @click.stop="triggerDownload(f.path)"
            />
            <UButton
              color="error"
              variant="ghost"
              size="sm"
              icon="i-lucide-trash-2"
              title="Delete"
              :data-testid="`delete-${f.path}`"
              :aria-label="`Delete ${f.path}`"
              @click.stop="requestDelete(f.path)"
            />
          </template>
        </li>
      </ul>
    </div>
    <ConfirmDialog
      :open="!!pendingDelete"
      title="Delete"
      data-testid="delete-confirm"
      @confirm="confirmDelete"
      @close="cancelDelete"
    >
      <p v-if="pendingDelete" class="text-sm">
        Delete <strong>{{ basename(pendingDelete) }}</strong>? This cannot be undone.
      </p>
    </ConfirmDialog>
  </PageShell>
</template>
