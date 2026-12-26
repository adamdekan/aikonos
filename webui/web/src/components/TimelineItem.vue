<script setup>
// One line of a chat timeline: icon, title, and a quieter detail.
defineProps({
  icon: { type: String, required: true },
  iconClass: { type: String, default: "text-muted" },
});
</script>

<template>
  <div class="flex items-start gap-2 text-sm">
    <UIcon :name="icon" :class="['mt-0.5 size-3.5 shrink-0', iconClass]" />
    <div class="flex min-w-0 flex-col">
      <span class="text-default"><slot /></span>
      <span class="text-xs break-words text-muted"><slot name="detail" /></span>
    </div>
  </div>
</template>
