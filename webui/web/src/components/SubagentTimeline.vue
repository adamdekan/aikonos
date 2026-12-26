<script setup>
// Fan-out timeline row-per-branch.
// Unlike SkillTimeline/MemoryTimeline (one-shot), branches are two-phase: a
// "running" row created at spawn is mutated in place to a terminal status by
// useAguiRun.js's onSubagentCompleted. This component is pure display over
// whatever branch list it is handed.
import TimelineItem from "./TimelineItem.vue";
import { toMicros, fmtAmountPrecise } from "../lib/money.js";

defineProps({
  // [{ index, task, role?, status: "running"|"ok"|"failure", failure?, cost }]
  branches: { type: Array, default: () => [] },
});

const FAILURE_LABEL = {
  error: "failed",
  timeout: "timed out",
  denied: "needs to run directly in chat",
  systemic: "system error",
};

function statusIcon(b) {
  if (b.status === "running") return "i-lucide-loader-circle";
  if (b.status === "ok") return "i-lucide-check";
  if (b.failure === "timeout") return "i-lucide-clock";
  if (b.failure === "denied") return "i-lucide-pause";
  return "i-lucide-x"; // error / systemic / unrecognized failure kind
}

function statusClass(b) {
  if (b.status === "running") return "animate-spin text-primary";
  return b.status === "ok" ? "text-success" : "text-error";
}

function statusLabel(b) {
  if (b.status === "running") return "running";
  if (b.status === "ok") return "done";
  return FAILURE_LABEL[b.failure] || "failed";
}

// cost is a major-unit float (proto double), not micro-units — route through
// money.js's own conversion so this renders like every other cost in the UI
// (SessionUsage.vue precedent) instead of a bespoke formatter.
function fmtCost(cost) {
  return fmtAmountPrecise(toMicros(cost ?? 0));
}

function allResolved(branches) {
  return branches.length > 0 && branches.every((b) => b.status !== "running");
}

function total(branches) {
  return branches.reduce((sum, b) => sum + (b.cost ?? 0), 0);
}
</script>

<template>
  <div class="subagent-timeline flex flex-col gap-1.5" data-testid="subagent-timeline">
    <TimelineItem
      v-for="b in branches"
      :key="b.index"
      :icon="statusIcon(b)"
      :icon-class="statusClass(b)"
      :class="[
        'subagent-timeline-item',
        `subagent-timeline-item--${b.status}`,
        b.failure && `subagent-timeline-item--${b.failure}`,
      ]"
    >
      agent spawned to do {{ b.task }}
      <template #detail>
        {{ statusLabel(b) }}
        <template v-if="b.status !== 'running'">· {{ fmtCost(b.cost) }}</template>
      </template>
    </TimelineItem>
    <div v-if="allResolved(branches)" class="ps-5.5 text-xs text-muted" data-testid="subagent-timeline-total">
      Total: {{ fmtCost(total(branches)) }}
    </div>
  </div>
</template>
