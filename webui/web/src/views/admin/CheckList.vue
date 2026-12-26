<script setup>
import { ref, computed } from "vue";
import { autoScrollbar } from "../../lib/autoScrollbar.js";

const vAutoscroll = autoScrollbar;

const props = defineProps({
  items:        { type: Array,   required: true },   // [{ id, label }]
  selected:     { type: Array,   required: true },   // array ref of selected ids
  testidPrefix: { type: String,  default: "" },      // e.g. "skill-", "mcp-", "provider-allow-"
  searchable:   { type: Boolean, default: false },
  emptyText:    { type: String,  default: "No items." },
});

const emit = defineEmits(["toggle"]);

// Show search when searchable AND items exceed the threshold.
const SEARCH_THRESHOLD = 8;
const showSearch = computed(() => props.searchable && props.items.length > SEARCH_THRESHOLD);

const query = ref("");
const filtered = computed(() => {
  if (!query.value.trim()) return props.items;
  const q = query.value.toLowerCase();
  return props.items.filter(i => i.label.toLowerCase().includes(q));
});

const selectedCount = computed(() => props.selected.length);

function isChecked(id) {
  return props.selected.includes(id);
}

function selectAll() {
  for (const item of props.items) {
    if (!props.selected.includes(item.id)) emit("toggle", item.id);
  }
}

function selectNone() {
  for (const item of props.items) {
    if (props.selected.includes(item.id)) emit("toggle", item.id);
  }
}
</script>

<template>
  <div class="flex w-full flex-col gap-2">
    <div v-if="showSearch" class="flex items-center gap-2">
      <UInput v-model="query" class="w-full sm:w-64" placeholder="Filter…" type="search" />
      <div class="flex items-center gap-1">
        <UButton color="neutral" variant="ghost" size="sm" type="button" @click="selectAll">All</UButton>
        <span class="text-dimmed">/</span>
        <UButton color="neutral" variant="ghost" size="sm" type="button" @click="selectNone">
          None
        </UButton>
      </div>
    </div>
    <div class="text-xs text-muted" v-if="selectedCount > 0">{{ selectedCount }} selected</div>
    <div v-if="items.length === 0" class="text-sm text-muted">{{ emptyText }}</div>
    <div
      v-else
      class="flex max-h-52 flex-col gap-2 overflow-y-auto rounded-md border border-default p-3 scroll-min"
      v-autoscroll
    >
      <USwitch
        v-for="item in filtered"
        :key="item.id"
        :label="item.label"
        :model-value="isChecked(item.id)"
        :data-testid="testidPrefix + item.id"
        :aria-label="item.label"
        @update:model-value="emit('toggle', item.id)"
      />
      <span v-if="filtered.length === 0 && query" class="text-muted">No matches.</span>
    </div>
  </div>
</template>
