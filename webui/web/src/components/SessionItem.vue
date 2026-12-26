<script setup>
import { ref, computed, nextTick } from "vue";
import { useRouter } from "vue-router";
import { useSessionsStore } from "../store/sessions.js";

const props = defineProps({
  session: { type: Object, required: true },
  active: { type: Boolean, default: false },
});

const router = useRouter();
const sessionsStore = useSessionsStore();

const menuOpen = ref(false);
const confirmDelete = ref(false);
const renamePending = ref(false);
const renaming = ref(false);
const renameValue = ref("");
const renameInput = ref(null);

function resume() {
  if (renaming.value) return;
  const q = { session: props.session.id };
  if (props.session.agent_id) q.agent = props.session.agent_id;
  router.push({ path: "/chat", query: q });
}

function startRename() {
  renameValue.value = props.session.title || "";
  renaming.value = true;
  nextTick(() => {
    const input = renameInput.value?.inputRef;
    input?.focus();
    input?.select();
  });
}

function commitRename() {
  if (!renaming.value) return;
  renaming.value = false;
  const val = renameValue.value.trim();
  if (val && val !== props.session.title) {
    sessionsStore.rename(props.session.id, val);
  }
}

function cancelRename() {
  renaming.value = false;
}

function onDelete(e) {
  // First pick arms the item and keeps the menu open; the second deletes.
  if (!confirmDelete.value) {
    e.preventDefault();
    confirmDelete.value = true;
    return;
  }
  sessionsStore.remove(props.session.id);
}

const menuItems = computed(() => [
  { label: "Rename", icon: "i-lucide-pencil", onSelect: () => { renamePending.value = true; } },
  {
    label: props.session.pinned ? "Unpin" : "Pin",
    icon: props.session.pinned ? "i-lucide-pin-off" : "i-lucide-pin",
    onSelect: () => sessionsStore.togglePin(props.session.id),
  },
  {
    label: confirmDelete.value ? "Confirm?" : "Delete",
    icon: "i-lucide-trash-2",
    color: "error",
    onSelect: onDelete,
  },
]);

function onMenuOpen(open) {
  if (open) confirmDelete.value = false;
}

// The closing menu hands focus back to its trigger, which would blur (and so
// commit) the rename input. Start the rename at that point instead.
function onCloseAutoFocus(e) {
  if (!renamePending.value) return;
  e.preventDefault();
  renamePending.value = false;
  startRename();
}
</script>

<template>
  <div
    :class="[
      'session-item group flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md py-1 ps-2.5 pe-1 text-sm hover:bg-elevated hover:text-default focus-visible:outline-2 focus-visible:outline-primary',
      active ? 'active bg-accented font-medium text-highlighted' : 'text-muted',
    ]"
    :title="session.title"
    role="link"
    tabindex="0"
    :aria-current="active ? 'page' : undefined"
    @click="resume"
    @keydown.enter.self="resume"
  >
    <!-- Broker-written scheduled sessions -->
    <span v-if="session.source === 'schedule'" class="sched-badge flex shrink-0" title="Scheduled run">
      <UIcon name="i-lucide-clock" class="size-3.5" />
    </span>
    <!-- Agent-bound rows -->
    <span
      v-if="session.agent_id"
      class="agent-badge flex shrink-0 text-primary"
      :title="session.agent_name || session.agent_id"
    >
      <UIcon name="i-lucide-bot" class="size-3.5" />
    </span>
    <!-- On an agent row, hover swaps the title for the agent name. -->
    <span v-if="!renaming" class="min-w-0 flex-1 truncate">
      <span :class="session.agent_id && 'group-hover:hidden'">{{ session.title || "Untitled" }}</span>
      <span v-if="session.agent_id" class="agent-hover-name hidden text-primary group-hover:inline">{{
        session.agent_name || session.agent_id
      }}</span>
    </span>
    <UInput
      v-else
      ref="renameInput"
      v-model="renameValue"
      size="xs"
      class="min-w-0 flex-1"
      aria-label="Session title"
      @keydown.enter="commitRename"
      @keydown.esc="cancelRename"
      @blur="commitRename"
      @click.stop
    />
    <UDropdownMenu
      v-model:open="menuOpen"
      :items="menuItems"
      :content="{ align: 'end', onCloseAutoFocus }"
      @update:open="onMenuOpen"
    >
      <UButton
        size="xs"
        icon="i-lucide-ellipsis-vertical"
        color="neutral"
        variant="ghost"
        class="shrink-0 text-muted opacity-60 focus-visible:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0 data-[state=open]:opacity-100"
        title="Options"
        aria-label="Session options"
        @click.stop
      />
    </UDropdownMenu>
  </div>
</template>
