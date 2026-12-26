<script setup>
// USelect / USelectMenu for option lists that may hold an empty value ("inherit
// default", "all"). Reka UI reserves "" for "nothing selected", so an item whose
// value is "" travels as a sentinel and comes back out as "".
import { computed } from "vue";

defineOptions({ inheritAttrs: false });

const NONE = "__none__";

const props = defineProps({
  // [{ label, value, disabled? }] or groups: [[{ type: "label", label }, ...], ...]
  items: { type: Array, default: () => [] },
  modelValue: { type: [String, Number], default: "" },
  placeholder: { type: String, default: undefined },
  // A filter box inside the menu, for lists that grow with the tenant.
  searchable: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(["update:modelValue"]);

const encodeItem = (i) => (i.type === "label" || i.value !== "" ? i : { ...i, value: NONE });
const encoded = computed(() =>
  props.items.map((i) => (Array.isArray(i) ? i.map(encodeItem) : encodeItem(i))),
);
const hasEmpty = computed(() => props.items.flat().some((i) => i.value === ""));

const inner = computed({
  get: () => (props.modelValue === "" ? (hasEmpty.value ? NONE : "") : props.modelValue),
  set: (v) => emit("update:modelValue", v === NONE ? "" : v),
});
</script>

<template>
  <USelectMenu
    v-if="searchable"
    :model-value="inner === '' ? null : inner"
    value-key="value"
    :items="encoded"
    :placeholder="placeholder"
    :disabled="disabled"
    v-bind="$attrs"
    @update:model-value="(v) => (inner = v)"
  />
  <USelect
    v-else
    :model-value="inner"
    :items="encoded"
    :placeholder="placeholder"
    :disabled="disabled"
    v-bind="$attrs"
    @update:model-value="(v) => (inner = v)"
  />
</template>
