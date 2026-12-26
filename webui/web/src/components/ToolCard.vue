<script setup>

const props = defineProps({
  id:      { type: String, required: true },
  name:    { type: String, required: true },
  // argsJson is the raw JSON string received from TOOL_CALL_ARGS delta.
  argsJson: { type: String, default: "" },
  result:  { type: String, default: null },
  isError: { type: Boolean, default: false },
  // null = in progress, false = done (ok), true = error
  done:    { type: Boolean, default: false },
});

function prettyArgs(raw) {
  if (!raw) return "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function prettyResult(raw) {
  if (raw === null || raw === undefined) return "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
</script>

<template>
  <div class="group relative inline-flex self-start">
    <UBadge
      :color="isError ? 'error' : done ? 'success' : 'neutral'"
      variant="outline"
      size="md"
      :icon="isError ? 'i-lucide-x' : done ? 'i-lucide-check' : 'i-lucide-code'"
      class="font-mono"
      data-testid="tool-chip"
      tabindex="0"
    >
      <span>{{ name }}</span>
      <UBadge size="sm">governed</UBadge>
    </UBadge>
    <!-- Shown on hover or focus. -->
    <div
      class="absolute start-0 top-full z-10 mt-1 hidden max-h-80 w-max max-w-[min(35rem,80vw)] flex-col gap-1.5 overflow-y-auto rounded-md border border-default bg-(--bg-elevated) p-3 shadow-lg group-focus-within:flex group-hover:flex"
      data-testid="tool-popover"
    >
      <div class="font-mono text-sm font-semibold">{{ name }}</div>
      <template v-if="argsJson">
        <div class="text-xs font-semibold text-muted">args</div>
        <pre
          class="overflow-x-auto rounded-md border border-default bg-default p-2 font-mono text-xs whitespace-pre-wrap text-muted"
          >{{ prettyArgs(argsJson) }}</pre>
      </template>
      <template v-if="result !== null">
        <div class="text-xs font-semibold text-muted">result</div>
        <pre
          :class="[
            'overflow-x-auto rounded-md border border-default bg-default p-2 font-mono text-xs whitespace-pre-wrap',
            isError ? 'text-error' : 'text-muted',
          ]"
          >{{ prettyResult(result) }}</pre>
      </template>
    </div>
  </div>
</template>
