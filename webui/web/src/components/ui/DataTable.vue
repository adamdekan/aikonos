<script setup>
// UTable behind the app's column shape: [{ key, label, width? }]. Each cell is
// the slot `#<key>="{ row, index }"`, or the plain value when there is none.
import { computed, ref, watch } from "vue";

const props = defineProps({
  columns:   { type: Array,  required: true },
  rows:      { type: Array,  default: () => [] },
  loading:   { type: Boolean, default: false },
  emptyText: { type: String, default: "No data." },
  emptyIcon: { type: String, default: undefined },
  pageSize:  { type: Number, default: 0 },
  // Attributes for every body row (test ids).
  rowAttrs:  { type: Object, default: () => ({}) },
  // Given, rows are selectable by click, Enter or Space.
  onRowSelect: { type: Function, default: undefined },
});

const page = ref(1);
const totalPages = computed(() =>
  props.pageSize > 0 ? Math.max(1, Math.ceil(props.rows.length / props.pageSize)) : 1,
);
watch(totalPages, (n) => { if (page.value > n) page.value = n; });

const visibleRows = computed(() => {
  if (props.pageSize <= 0) return props.rows;
  const start = (page.value - 1) * props.pageSize;
  return props.rows.slice(start, start + props.pageSize);
});

const tableColumns = computed(() =>
  props.columns.map((c) => ({
    id: c.key,
    accessorFn: (row) => row[c.key],
    header: c.label,
    meta: c.width ? { style: { th: { width: c.width } } } : undefined,
  })),
);

// UTable has no per-row attributes. The hook runs after its children rendered.
function applyRowAttrs(el) {
  for (const tr of el.querySelectorAll("tbody > tr[data-slot='tr']")) {
    for (const [name, value] of Object.entries(props.rowAttrs)) tr.setAttribute(name, value);
  }
}
const vRowAttrs = { mounted: applyRowAttrs, updated: applyRowAttrs };

function select(_event, row) {
  props.onRowSelect?.(row.original);
}
</script>

<template>
  <div class="w-full min-w-0">
    <div v-if="loading" class="flex flex-col gap-2" role="status" aria-label="Loading">
      <USkeleton v-for="n in 4" :key="n" class="h-10 w-full" />
    </div>
    <UEmpty v-else-if="rows.length === 0" :icon="emptyIcon" :description="emptyText" variant="outline" />
    <div v-else v-row-attrs class="overflow-hidden rounded-lg border border-default">
      <UTable
        :data="visibleRows"
        :columns="tableColumns"
        :on-select="onRowSelect ? select : undefined"
        :ui="{ base: columns.length > 3 ? 'w-full min-w-160' : '', th: 'py-2.5 whitespace-nowrap', td: 'py-2.5 align-middle whitespace-normal text-default' }"
      >
        <template v-for="c in columns" :key="c.key" #[`${c.key}-cell`]="{ row }">
          <slot :name="c.key" :row="row.original" :index="row.index">{{ row.original[c.key] }}</slot>
        </template>
      </UTable>
      <div
        v-if="totalPages > 1"
        class="flex items-center gap-3 border-t border-default px-3 py-2 text-xs text-muted"
      >
        <UButton size="xs" color="neutral" variant="outline" :disabled="page <= 1" @click="page--">
          Prev
        </UButton>
        <span>page {{ page }} of {{ totalPages }}</span>
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :disabled="page >= totalPages"
          @click="page++"
        >
          Next
        </UButton>
      </div>
    </div>
  </div>
</template>
