<script setup>
// Button that opens the file picker. Extra attributes (accept, data-testid, …)
// land on the file input; `change` is the input's own event.
import { ref } from "vue";

defineOptions({ inheritAttrs: false });

defineProps({
  label: { type: String, required: true },
  icon: { type: String, default: "i-lucide-upload" },
  loading: { type: Boolean, default: false },
  color: { type: String, default: "primary" },
  variant: { type: String, default: "solid" },
  size: { type: String, default: "md" },
});
const emit = defineEmits(["change"]);

const input = ref(null);
</script>

<template>
  <span class="inline-flex">
    <UButton
      :label="label"
      :icon="icon"
      :color="color"
      :variant="variant"
      :size="size"
      :loading="loading"
      @click="input.click()"
    />
    <input
      ref="input"
      type="file"
      class="hidden"
      :aria-label="label"
      :disabled="loading"
      v-bind="$attrs"
      @change="emit('change', $event)"
    />
  </span>
</template>
