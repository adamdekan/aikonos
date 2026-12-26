<script setup>
import { ref } from "vue";

const props = defineProps({
  title:       { type: String,  required: true },
  icon:        { type: String,  default: "" },
  description: { type: String,  default: "" },
  collapsible: { type: Boolean, default: false },
  open:        { type: Boolean, default: true },
});

const emit = defineEmits(["update:open"]);

// Local collapse state; prop is initial value only (uncontrolled by default).
const isOpen = ref(props.open);
const bodyId = `fs-body-${Math.random().toString(36).slice(2)}`;

function toggle() {
  if (!props.collapsible) return;
  isOpen.value = !isOpen.value;
  emit("update:open", isOpen.value);
}
</script>

<template>
  <fieldset class="flex min-w-0 flex-col gap-4">
    <legend class="sr-only">{{ title }}</legend>
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-default pb-2">
      <button
        v-if="collapsible"
        type="button"
        class="section-toggle flex items-center gap-2"
        :aria-expanded="isOpen.toString()"
        :aria-controls="bodyId"
        @click="toggle"
      >
        <UIcon v-if="icon" :name="icon" class="size-4 text-muted" />
        <span class="text-sm font-semibold text-highlighted">{{ title }}</span>
        <UIcon
          name="i-lucide-chevron-down"
          :class="['size-4 text-muted transition-transform', !isOpen && '-rotate-90']"
        />
      </button>
      <div v-else class="flex items-center gap-2">
        <UIcon v-if="icon" :name="icon" class="size-4 text-muted" />
        <span class="text-sm font-semibold text-highlighted">{{ title }}</span>
      </div>
      <p v-if="description" class="text-sm text-muted">{{ description }}</p>
    </div>
    <div v-show="!collapsible || isOpen" :id="bodyId" class="section-body flex flex-col gap-4">
      <slot />
    </div>
  </fieldset>
</template>
