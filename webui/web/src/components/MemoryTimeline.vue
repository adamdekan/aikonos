<script setup>
// Per-turn auto-recall chip: which memory concepts' frontmatter was injected as
// the prompt preamble. Display only —
// the injection already happened server-side.
import TimelineItem from "./TimelineItem.vue";

defineProps({
  // [{ id, scope, groupId?, title, status, trustTier, stale }]
  concepts: { type: Array, default: () => [] },
});

// scope="group" carries the group slug; every other scope is its bare name.
function scopeLabel(c) {
  return c.scope === "group" && c.groupId ? `${c.scope}:${c.groupId}` : c.scope;
}
</script>

<template>
  <div class="memory-timeline flex flex-col gap-1.5" data-testid="memory-timeline">
    <TimelineItem
      v-for="c in concepts"
      :key="`${c.id}:${c.scope}`"
      icon="i-lucide-brain"
      :class="['memory-timeline-item', c.stale && 'memory-timeline-item--stale opacity-60']"
    >
      <span class="text-muted">({{ scopeLabel(c) }})</span>
      {{ c.title || c.id }}
      <template #detail>
        {{ c.id }} · {{ c.status }} · {{ c.trustTier }}
        <template v-if="c.stale">, stale</template>
      </template>
    </TimelineItem>
  </div>
</template>
