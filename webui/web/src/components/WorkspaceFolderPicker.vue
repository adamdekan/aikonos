<script setup>
// Breadcrumb folder browser over the tenant's OneDrive drive root — lets the
// user pick a working folder. Mirrors
// RunWorkflowModal's modal pattern: props {visible}, emits close + select(path).
import { ref, computed, watch } from "vue";
import Modal from "./ui/Modal.vue";
import ErrorBanner from "./ui/ErrorBanner.vue";
import { listOneDriveFolders } from "../api/workspace.js";

const props = defineProps({
  visible: { type: Boolean, default: false },
});

const emit = defineEmits(["close", "select"]);

const currentDir = ref("");
const folders = ref([]);
const loading = ref(false);
const error = ref(null);

const breadcrumbs = computed(() => {
  const segs = currentDir.value ? currentDir.value.split("/") : [];
  const crumbs = [{ label: "OneDrive", path: "" }];
  let acc = "";
  for (const seg of segs) {
    acc = acc ? `${acc}/${seg}` : seg;
    crumbs.push({ label: seg, path: acc });
  }
  return crumbs;
});

async function load(dir) {
  loading.value = true;
  error.value = null;
  try {
    const resp = await listOneDriveFolders(dir);
    folders.value = resp.folders ?? [];
  } catch (err) {
    error.value = err?.message ?? "Failed to load folders";
  } finally {
    loading.value = false;
  }
}

// Reset to the drive root every time the picker opens — never resume the
// previously-browsed directory from a prior open.
watch(
  () => props.visible,
  (visible) => {
    if (!visible) return;
    currentDir.value = "";
    folders.value = [];
    error.value = null;
    load("");
  },
  { immediate: true },
);

function descend(folder) {
  currentDir.value = folder.path;
  load(folder.path);
}

function goToCrumb(path) {
  currentDir.value = path;
  load(path);
}

function retry() {
  load(currentDir.value);
}

function confirm() {
  emit("select", currentDir.value);
}

function close() {
  emit("close");
}

</script>

<template>
  <Modal class="picker-modal" :open="visible" title="Choose a OneDrive folder" @close="close">
    <nav class="flex flex-wrap items-center" aria-label="Folder path" data-testid="picker-breadcrumbs">
      <template v-for="(crumb, i) in breadcrumbs" :key="crumb.path">
        <UIcon v-if="i > 0" name="i-lucide-chevron-right" class="size-4 text-dimmed" />
        <UButton
          color="neutral"
          variant="link"
          size="sm"
          :data-testid="`picker-breadcrumb-${i}`"
          :label="crumb.label"
          @click="goToCrumb(crumb.path)"
        />
      </template>
    </nav>
    <ErrorBanner v-if="error" :message="error">
      <template #action>
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          data-testid="picker-retry-btn"
          label="Retry"
          @click="retry"
        />
      </template>
    </ErrorBanner>
    <div class="h-64 overflow-y-auto rounded-lg border border-default p-1" data-testid="picker-list">
      <p v-if="loading" class="p-6 text-center text-sm text-muted" data-testid="picker-loading">Loading…</p>
      <p v-else-if="!error && folders.length === 0" class="p-6 text-center text-sm text-muted">
        No folders here.
      </p>
      <ul v-else-if="!loading">
        <li v-for="folder in folders" :key="folder.path">
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-folder"
            class="w-full justify-start"
            data-testid="picker-folder"
            :label="folder.name"
            @click="descend(folder)"
          />
        </li>
      </ul>
    </div>
    <template #footer>
      <UButton
        color="neutral"
        variant="ghost"
        data-testid="picker-cancel-btn"
        label="Cancel"
        @click="close"
      />
      <UButton data-testid="picker-confirm-btn" label="Use this folder" @click="confirm" />
    </template>
  </Modal>
</template>
