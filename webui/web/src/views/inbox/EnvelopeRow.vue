<script setup>
import { computed } from "vue";

const props = defineProps({
  envelope: { type: Object, required: true },
});

const emit = defineEmits(["send-to-agent", "start-session", "dismiss", "review"]);

// A skill-transfer envelope carries no task to run — SendSkillTransfer
// never sets up a delegated
// intent, so it renders "Send to agent"/"New session" and reviews via the
// preview modal instead.
const isTransfer = computed(() => props.envelope.task?.kind === "skill_transfer");

// The name isn't a separate EnvelopeTask field — SendSkillTransfer fixes the
// envelope's intent to "Skill transfer: <name>" (same spec section), so that
// is the one place to read it from without an extra fetch.
// AG-11: the delegation's limits; the recipient's task is held to them.
const scopes  = computed(() => props.envelope.attenuatedScopes ?? []);
const maxCost = computed(() => Number(props.envelope.maxCostUnits ?? 0));

const transferSkillName = computed(() => (props.envelope.task?.intent ?? "").replace(/^Skill transfer: /, ""));
</script>

<template>
  <li
    class="flex flex-col gap-3 p-4 sm:flex-row sm:items-start rounded-lg border border-default bg-(--bg-elevated)"
    data-testid="envelope-row"
  >
    <div class="flex min-w-0 flex-1 flex-col gap-2">
      <template v-if="isTransfer">
        <span class="inline-flex items-center gap-1.5 text-sm font-medium">
          <UIcon name="i-lucide-send" class="size-3.5" />
          {{ envelope.fromDisplayName || envelope.fromUserId }}
        </span>
        <div
          class="max-h-40 overflow-y-auto text-sm whitespace-pre-wrap text-toned scroll-min"
          data-testid="transfer-info"
        >
          <UBadge color="info">Skill transfer</UBadge>
          {{ transferSkillName }}
        </div>
      </template>
      <template v-else>
        <span class="inline-flex items-center gap-1.5 text-sm font-medium">
          <UIcon name="i-lucide-send" class="size-3.5" />
          {{ envelope.fromDisplayName || envelope.fromUserId }}
        </span>
        <div
          class="max-h-40 overflow-y-auto text-sm whitespace-pre-wrap text-toned scroll-min"
          data-testid="intent-scroll"
          tabindex="-1"
        >
          {{ envelope.task?.intent }}
        </div>
        <div
          class="flex flex-wrap items-center gap-1.5 text-xs text-muted"
          :data-testid="`envelope-limits-${envelope.envelopeId}`"
        >
          <span>Limited to:</span>
          <UBadge v-if="scopes.length === 0">no scopes</UBadge>
          <UBadge v-for="s in scopes" :key="s">{{ s }}</UBadge>
          <span v-if="maxCost > 0">· max {{ maxCost }} cost units</span>
        </div>
      </template>
    </div>
    <div class="flex flex-wrap items-center gap-2 shrink-0">
      <template v-if="isTransfer">
        <UButton
          size="sm"
          icon="i-lucide-book-open"
          :data-testid="`review-${envelope.envelopeId}`"
          @click="emit('review', envelope)"
        >
          Review
        </UButton>
      </template>
      <template v-else>
        <UButton
          size="sm"
          icon="i-lucide-check"
          :data-testid="`send-to-agent-${envelope.envelopeId}`"
          @click="emit('send-to-agent', envelope)"
        >
          Send to agent
        </UButton>
        <UButton
          color="neutral"
          variant="outline"
          size="sm"
          icon="i-lucide-send"
          :data-testid="`start-session-${envelope.envelopeId}`"
          @click="emit('start-session', envelope)"
        >
          New session
        </UButton>
      </template>
      <UButton
        color="neutral"
        variant="ghost"
        size="sm"
        :data-testid="`dismiss-${envelope.envelopeId}`"
        @click="emit('dismiss', envelope.envelopeId)"
      >
        OK
      </UButton>
    </div>
  </li>
</template>
