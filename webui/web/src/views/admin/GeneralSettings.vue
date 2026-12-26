<script setup>
import PageShell from "../../components/ui/PageShell.vue";
import { ref, onMounted } from "vue";
import { get, put } from "../../api/client.js";

const entries  = ref([]);
const loading  = ref(false);
const forbidden = ref(false);

// Per-row state: edited value, save status, error message.
const rowValues  = ref({});
const rowSuccess = ref({});
const rowErrors  = ref({});

onMounted(async () => {
  loading.value = true;
  try {
    const resp = await get("/admin/config");
    if (resp.forbidden) { forbidden.value = true; return; }
    entries.value = resp.entries ?? [];
    for (const e of entries.value) {
      rowValues.value[e.key] = e.value;
    }
  } finally {
    loading.value = false;
  }
});

async function save(key) {
  rowSuccess.value[key] = false;
  rowErrors.value[key]  = "";
  try {
    await put("/admin/config", { body: { key, value: rowValues.value[key] } });
    rowSuccess.value[key] = true;
  } catch (err) {
    rowErrors.value[key] = String(err).replace(/^Error:\s*/, "");
  }
}
</script>

<template>
  <PageShell title="General configuration" icon="i-lucide-settings">
    <!-- not-an-admin empty-state -->
    <UEmpty
      v-if="forbidden"
      data-testid="forbidden"
      icon="i-lucide-shield-user"
      description="You are not a tenant admin."
    />
    <div v-else-if="loading" class="flex justify-center py-8">
      <UIcon
        name="i-lucide-loader-circle"
        class="size-5 animate-spin text-muted"
        aria-label="Loading"
      />
    </div>
    <template v-else>
      <div class="divide-y divide-default rounded-lg border border-default bg-(--bg-elevated)">
        <div
          v-for="entry in entries"
          :key="entry.key"
          data-testid="config-row"
          class="flex flex-col gap-2 p-4"
        >
          <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span class="text-highlighted font-mono text-xs break-all">{{ entry.key }}</span>
            <span class="text-xs text-muted">{{ entry.kind }}</span>
            <span class="text-xs text-muted">default: {{ entry.defaultValue }}</span>
          </div>
          <p v-if="entry.doc" class="text-sm text-muted">{{ entry.doc }}</p>
          <div class="flex max-w-xl items-center gap-2">
            <UInput
              data-testid="config-value-input"
              :aria-label="entry.key"
              type="text"
              class="w-full"
              v-model="rowValues[entry.key]"
            />
            <UButton data-testid="config-save-btn" @click="save(entry.key)">Save</UButton>
            <span v-if="rowSuccess[entry.key]" data-testid="config-row-success" class="text-sm text-success"
              >Saved</span
            >
          </div>
          <p v-if="rowErrors[entry.key]" data-testid="config-row-error" class="text-sm text-error">
            {{ rowErrors[entry.key] }}
          </p>
        </div>
      </div>
    </template>
  </PageShell>
</template>
