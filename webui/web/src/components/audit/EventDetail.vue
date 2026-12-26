<script setup>
import { ref } from "vue";
import { tsMillis, decision } from "./audit-format.js";

const props = defineProps({
  ev: { type: Object, required: true },
});

const copied = ref(null); // key that was just copied, for 1s feedback

function copyVal(key, val) {
  const s = typeof val === "object" ? JSON.stringify(val) : String(val);
  navigator.clipboard?.writeText(s).then(() => {
    copied.value = key;
    setTimeout(() => { copied.value = null; }, 1000);
  }).catch(() => {});
}

function copyJson() {
  navigator.clipboard?.writeText(JSON.stringify(props.ev, null, 2)).then(() => {
    copied.value = "__json__";
    setTimeout(() => { copied.value = null; }, 1000);
  }).catch(() => {});
}

// occurred_at and decision read as an ISO time and the decision's name, not
// as {seconds, nanos} and the proto enum number.
function shown(key, val) {
  if (key === "occurred_at" && val) return new Date(tsMillis(props.ev)).toISOString();
  if (key === "decision") return decision(props.ev)?.label ?? val;
  return typeof val === "object" ? JSON.stringify(val) : val;
}

function fieldEntries(ev) {
  return Object.entries(ev)
    .filter(([k]) => !k.startsWith("_") && k !== "context")
    .map(([k, v]) => [k, shown(k, v)]);
}
</script>

<template>
  <div class="flex flex-col gap-3 rounded-lg border border-default bg-(--bg-elevated) p-4 text-sm">
    <div class="flex items-center justify-between gap-2">
      <span class="font-semibold text-highlighted">Event detail</span>
      <UButton
        color="neutral"
        variant="ghost"
        size="sm"
        icon="i-lucide-copy"
        title="Copy event JSON"
        :label="copied === '__json__' ? 'copied' : 'Copy JSON'"
        @click="copyJson"
      />
    </div>
    <div class="flex flex-col">
      <button
        v-for="[key, val] in fieldEntries(ev)"
        :key="key"
        type="button"
        class="detail-field grid grid-cols-[minmax(8rem,14rem)_1fr] items-baseline gap-3 rounded-md px-2 py-1 text-start hover:bg-elevated"
        title="Click to copy"
        @click="copyVal(key, val)"
      >
        <span class="truncate text-muted">{{ key }}</span>
        <span
          :class="['font-mono text-xs wrap-anywhere', copied === key ? 'text-success' : 'text-default']"
          >{{ val }}</span
        >
      </button>
    </div>
    <div v-if="ev.context !== undefined" class="flex flex-col gap-1.5 px-2">
      <span class="text-muted">context</span>
      <pre
        class="max-h-96 overflow-auto rounded-md border border-default bg-default p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere"
        >{{ JSON.stringify(ev.context, null, 2) }}</pre>
    </div>
  </div>
</template>
