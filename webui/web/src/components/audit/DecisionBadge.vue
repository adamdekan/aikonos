<script setup>
import { DECISION } from "./audit-format.js";

const props = defineProps({
  // numeric decision value (1-4) or string
  decision: { type: [Number, String], default: null },
});

const info = props.decision != null ? DECISION[props.decision] ?? { label: String(props.decision), color: "neutral", glyph: null } : null;
</script>

<template>
  <UBadge
    v-if="info"
    class="decision-badge"
    :color="info.color"
    :icon="info.glyph ?? undefined"
    :label="info.label"
  />
</template>
