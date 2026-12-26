<script setup>
import TimelineItem from "./TimelineItem.vue";

defineProps({
  // [{ name, description, status: "loaded"|"suppressed", reason? }]
  skills: { type: Array, default: () => [] },
});
</script>

<template>
  <div class="skill-timeline flex flex-col gap-1.5" data-testid="skill-timeline">
    <TimelineItem
      v-for="skill in skills"
      :key="`${skill.name}:${skill.status}`"
      :icon="skill.status === 'suppressed' ? 'i-lucide-x' : 'i-lucide-book-open'"
      :class="[
        'skill-timeline-item',
        skill.status === 'suppressed' && 'skill-timeline-item--suppressed opacity-60',
      ]"
    >
      {{ skill.name }}
      <template #detail>{{ skill.status === "suppressed" ? skill.reason : skill.description }}</template>
    </TimelineItem>
  </div>
</template>
