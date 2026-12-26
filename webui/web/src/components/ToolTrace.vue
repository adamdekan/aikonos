<script setup>
import { computed } from "vue";
import ToolDots from "./ToolDots.vue";
import { toolLabel } from "../lib/toolLabels.js";

const props = defineProps({
  // Live assistant tool entries: [{ id, name, description, result, isError }]
  tools: { type: Array, default: () => [] },
  // active: this is the live assistant message of an in-flight run. Gates every
  // dots animation — a settled/historical message shows static lines only.
  active: { type: Boolean, default: false },
  // textStreaming: the run is currently emitting assistant text. When true the
  // text itself is the progress indicator, so no standalone dots are shown.
  textStreaming: { type: Boolean, default: false },
});

// A tool is "running" while the run is active and it has neither a result nor an
// error — its inline dots stand in for the pending result.
function isRunning(tool) {
  return props.active && tool.result == null && !tool.isError;
}

// Standalone dots: the run is active, no text is streaming, and no tool is
// mid-flight — i.e. we are waiting on the model's next step. Guarantees the
// no-blank-progress invariant between a tool result and the next event.
const showStandaloneDots = computed(
  () => props.active && !props.textStreaming && !props.tools.some(isRunning),
);
</script>

<template>
  <div
    v-if="tools.length > 0 || showStandaloneDots"
    class="flex flex-col gap-1 text-sm"
    data-testid="tool-trace"
  >
    <div
      v-for="tool in tools"
      :key="tool.id"
      :class="['tool-trace-line flex items-center gap-2', tool.isError ? 'text-error' : 'text-muted']"
    >
      <span class="min-w-0 break-words">{{ toolLabel(tool) }}</span>
      <ToolDots v-if="isRunning(tool)" class="tool-trace-dots" label="running" />
    </div>
    <ToolDots
      v-if="showStandaloneDots"
      class="tool-trace-dots py-1"
      label="working"
      data-testid="tool-trace-standalone-dots"
    />
  </div>
</template>
