<script setup>
import { revealHidden } from "../lib/revealHidden.js";

const props = defineProps({
  args: { type: Object, default: null },
  depth: { type: Number, default: 0 },
});

const MAX_DEPTH = 4;

function isScalar(val) {
  return val === null || typeof val !== "object";
}

function countLabel(val) {
  if (Array.isArray(val)) return `[ ${val.length} item${val.length !== 1 ? "s" : ""} ]`;
  return `{ ${Object.keys(val).length} key${Object.keys(val).length !== 1 ? "s" : ""} }`;
}

function stringify(val) {
  if (val === null) return "null";
  if (typeof val === "boolean") return val ? "true" : "false";
  return revealHidden(val);
}

// True when a key or value carried characters revealHidden escaped (F213).
function hidden(...texts) {
  return texts.some((t) => revealHidden(t) !== String(t));
}
</script>

<template>
  <!-- Empty / absent state -->
  <p v-if="!args || Object.keys(args).length === 0" class="text-sm text-dimmed italic">No arguments</p>
  <dl v-else class="flex flex-col gap-2">
    <template v-for="(val, key) in args" :key="key">
      <!-- Scalar row -->
      <div v-if="isScalar(val)" class="arg-row grid grid-cols-[minmax(5rem,30%)_1fr] items-baseline gap-x-3">
        <dt class="truncate text-sm text-muted">{{ revealHidden(key) }}</dt>
        <dd class="font-mono text-sm break-words wrap-anywhere whitespace-pre-wrap text-default">
          {{ stringify(val)
          }}<span
            v-if="hidden(key, val)"
            class="arg-hidden ms-2 rounded-md border border-error px-1 font-sans text-xs whitespace-nowrap text-error"
            >hidden characters</span
          >
        </dd>
      </div>
      <!-- Depth cap: render as compact pre rather than recurse endlessly -->
      <div
        v-else-if="depth >= MAX_DEPTH"
        class="arg-row grid grid-cols-[minmax(5rem,30%)_1fr] items-baseline gap-x-3"
      >
        <dt class="truncate text-sm text-muted">{{ revealHidden(key) }}</dt>
        <dd
          class="rounded-md border border-default bg-default p-2 font-mono text-sm wrap-anywhere whitespace-pre-wrap text-default"
        >
          {{ revealHidden(JSON.stringify(val))
          }}<span
            v-if="hidden(key, JSON.stringify(val))"
            class="arg-hidden ms-2 rounded-md border border-error px-1 font-sans text-xs whitespace-nowrap text-error"
            >hidden characters</span
          >
        </dd>
      </div>
      <!-- Nested object/array — native <details>, open so nothing an approver
           signs off on is hidden by default (M-28) -->
      <div v-else class="arg-row">
        <details class="w-full [&[open]>summary>.args-chevron]:rotate-90" open>
          <summary class="flex cursor-pointer list-none items-center gap-2 py-1 text-sm select-none">
            <UIcon name="i-lucide-chevron-right" class="args-chevron size-3.5 shrink-0 text-dimmed" />
            <span class="truncate text-sm text-muted">{{ revealHidden(key) }}</span>
            <span
              v-if="hidden(key)"
              class="arg-hidden ms-2 rounded-md border border-error px-1 font-sans text-xs whitespace-nowrap text-error"
              >hidden characters</span
            >
            <span class="font-mono text-xs text-dimmed">{{ countLabel(val) }}</span>
          </summary>
          <div class="ps-4 pt-1">
            <ArgsView :args="val" :depth="depth + 1" />
          </div>
        </details>
      </div>
    </template>
  </dl>
</template>
