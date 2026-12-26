<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import ToolCard from "./ToolCard.vue";
import ToolTrace from "./ToolTrace.vue";
import MarkdownMessage from "./MarkdownMessage.vue";
import SkillTimeline from "./SkillTimeline.vue";
import MemoryTimeline from "./MemoryTimeline.vue";
import SubagentTimeline from "./SubagentTimeline.vue";
import { useToast } from "./ui/useToast.js";
import { usePrefsStore } from "../store/prefs.js";

const prefsStore = usePrefsStore();

const props = defineProps({
  // Array of message objects: { role, text, tools, error }
  messages: { type: Array, default: () => [] },
  // Suppresses the edit affordance while a run is streaming — editing mid-run
  // would splice the buffer out from under the active assistant message. Also
  // gates the live tool-trace dots on the last assistant message.
  running: { type: Boolean, default: false },
  // True while assistant text is actively streaming — the tool trace uses it to
  // suppress the standalone dots (the text itself is the progress indication).
  textStreaming: { type: Boolean, default: false },
  // Something below needs the reader (a pending approval): said on the
  // jump button, because the list no longer scrolls to it by itself.
  attention: { type: Boolean, default: false },
});

// The live assistant message is the last one in the buffer; only its trace shows
// the in-flight dots. isActiveAssistant(idx) is false for every historical turn.
function isActiveAssistant(idx) {
  return props.running && idx === props.messages.length - 1
    && props.messages[idx]?.role === "assistant";
}

// reply: user wants to compose a follow-up referencing this assistant message.
// edit:  user edited their own message at `index`; the conversation is re-run
//        from that point with the new text (everything after it is discarded).
// retry: go on after a failed answer or a lost connection.
const emit = defineEmits(["reply", "edit", "retry"]);

const { push: toast } = useToast();

// A failed answer offers a way on. Last message only: further up, the
// conversation has moved on.
function retryActions(msg, idx) {
  if (props.running || idx !== props.messages.length - 1) return [];
  return [{
    label: msg.lost === "unreachable" ? "Reconnect" : "Send again",
    icon: "i-lucide-rotate-cw",
    color: "neutral",
    variant: "outline",
    "data-testid": "msg-retry",
    onClick: () => emit("retry"),
  }];
}

// ── inline edit state (user messages only) ───────────────────────────────────
const editingIdx = ref(null);
const editDraft   = ref("");
const editRef     = ref(null);

function startEdit(idx, text) {
  editingIdx.value = idx;
  editDraft.value  = text;
  nextTick(() => {
    const field = editRef.value?.[0] ?? editRef.value;
    field?.textareaRef?.focus();
  });
}

function cancelEdit() {
  editingIdx.value = null;
  editDraft.value  = "";
}

function saveEdit(idx) {
  const text = editDraft.value.trim();
  if (!text) return;
  editingIdx.value = null;
  emit("edit", idx, text);
}

function onEditKeydown(e, idx) {
  if (e.key === "Escape") {
    e.preventDefault();
    cancelEdit();
  } else if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    saveEdit(idx);
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text ?? "");
    toast("ok", "Copied to clipboard.");
  } catch {
    toast("error", "Copy failed.");
  }
}

// ── scrolling ─────────────────────────────────────────────────────────────────
// New content keeps the end in view only while the reader is there. Scrolling
// up stops that; coming back to the end, or sending a message, starts it again.
const NEAR_END_PX = 48;
const listRef  = ref(null);
const innerRef = ref(null);
const atEnd    = ref(true);
let lastTop = 0;

function scrollToEnd() {
  atEnd.value = true;
  const el = listRef.value;
  if (el) el.scrollTop = el.scrollHeight;
}

function onScroll() {
  const el = listRef.value;
  const left = el.scrollHeight - el.clientHeight - el.scrollTop;
  // Direction first: a small step up from the end is still a step up.
  if (left <= 1) atEnd.value = true;
  else if (el.scrollTop < lastTop) atEnd.value = false;
  else if (left < NEAR_END_PX) atEnd.value = true;
  lastTop = el.scrollTop;
}

// Ahead of the scroll event, so text arriving in between does not undo it.
function onWheel(e) {
  const el = listRef.value;
  if (e.deltaY < 0 && el.scrollHeight > el.clientHeight) atEnd.value = false;
}

const userTurns = (list) => list.reduce((n, m) => n + (m.role === "user" ? 1 : 0), 0);
let seenList  = props.messages;
let seenTurns = userTurns(props.messages);

watch(
  () => props.messages,
  async (list) => {
    const turns = userTurns(list);
    if (list !== seenList || turns > seenTurns) atEnd.value = true;
    seenList = list;
    seenTurns = turns;
    await nextTick();
    if (atEnd.value) scrollToEnd();
  },
  { deep: true }
);

// Markdown, tool cards and approval cards settle after the update that caused
// them; follow their height too.
let resizes;
onMounted(() => {
  if (typeof ResizeObserver === "undefined") return;
  resizes = new ResizeObserver(() => { if (atEnd.value) scrollToEnd(); });
  resizes.observe(innerRef.value);
});
onBeforeUnmount(() => resizes?.disconnect());
</script>

<template>
  <div
    ref="listRef"
    class="message-list scroll-min min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6"
    v-autoscroll
    @scroll.passive="onScroll"
    @wheel.passive="onWheel"
  >
    <div ref="innerRef" class="message-list-inner mx-auto flex w-full max-w-3xl flex-col gap-4">
      <template v-for="(msg, idx) in messages" :key="idx">
        <!-- User row: bubble + edit affordance / inline editor -->
        <div v-if="msg.role === 'user'" class="msg-row msg-row--user group flex flex-col items-end gap-1">
          <template v-if="editingIdx === idx">
            <div class="flex w-full max-w-[85%] flex-col gap-2 sm:max-w-[70%]">
              <UTextarea
                class="w-full"
                ref="editRef"
                v-model="editDraft"
                :rows="2"
                autoresize
                aria-label="Edit message"
                data-testid="edit-input"
                @keydown="onEditKeydown($event, idx)"
              />
              <div class="flex justify-end gap-2">
                <UButton color="neutral" variant="outline" data-testid="edit-cancel" @click="cancelEdit">
                  Cancel
                </UButton>
                <UButton data-testid="edit-save" :disabled="!editDraft.trim()" @click="saveEdit(idx)">
                  Save &amp; resend
                </UButton>
              </div>
            </div>
          </template>
          <template v-else>
            <div
              class="bubble--user max-w-[85%] rounded-lg border border-default bg-(--bg-elevated) px-3.5 py-2.5 text-[0.9375rem] leading-relaxed break-words whitespace-pre-wrap sm:max-w-[70%]"
            >
              {{ msg.text }}
            </div>
            <div
              class="flex gap-1 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0"
            >
              <UButton
                color="neutral"
                variant="ghost"
                size="sm"
                icon="i-lucide-pencil"
                data-testid="msg-edit"
                title="Edit and resend from here"
                aria-label="Edit message"
                :disabled="running"
                @click="startEdit(idx, msg.text)"
              ></UButton>
            </div>
          </template>
        </div>
        <!-- Skills timeline row: static, no hover actions -->
        <div v-else-if="msg.role === 'skills'" class="msg-row msg-row--skills">
          <SkillTimeline :skills="msg.skills" />
        </div>
        <!-- Recalled-memory row: static, no hover actions -->
        <div v-else-if="msg.role === 'memory'" class="msg-row msg-row--skills">
          <MemoryTimeline :concepts="msg.concepts" />
        </div>
        <!-- Subagent fan-out timeline row: static, no hover actions -->
        <div v-else-if="msg.role === 'subagents'" class="msg-row msg-row--skills">
          <SubagentTimeline :branches="msg.branches" />
        </div>
        <!-- Assistant row: text stream + tool cards + copy/reply actions -->
        <div
          v-else-if="msg.role === 'assistant'"
          class="msg-row msg-row--assistant group flex flex-col gap-1"
        >
          <div class="flex min-w-0 flex-col gap-2 text-[0.9375rem] leading-relaxed">
            <ToolTrace
              :tools="msg.tools || []"
              :active="isActiveAssistant(idx)"
              :text-streaming="textStreaming"
            />
            <MarkdownMessage v-if="msg.text" :text="msg.text" />
            <ToolCard
              v-for="tool in prefsStore.debugBroker ? msg.tools : []"
              :key="tool.id"
              :id="tool.id"
              :name="tool.name"
              :args-json="tool.argsJson"
              :result="tool.result"
              :is-error="tool.isError"
              :done="tool.done"
            />
            <UAlert
              v-if="msg.error"
              color="error"
              variant="subtle"
              icon="i-lucide-circle-alert"
              :description="msg.error"
              :actions="retryActions(msg, idx)"
            />
            <p
              v-if="msg.stopped"
              class="flex items-center gap-1.5 text-xs text-muted"
              data-testid="msg-stopped"
            >
              <UIcon name="i-lucide-circle-stop" class="size-3.5" />
              Stopped
            </p>
          </div>
          <div
            v-if="msg.text"
            class="-ms-1.5 flex gap-1 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0"
          >
            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-lucide-copy"
              data-testid="msg-copy"
              title="Copy response"
              aria-label="Copy response"
              @click="copyText(msg.text)"
            ></UButton>
            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-lucide-reply"
              data-testid="msg-reply"
              title="Reply to this response"
              aria-label="Reply"
              @click="emit('reply', msg.text)"
            ></UButton>
          </div>
        </div>
      </template>
      <!-- Inline cards the view appends to the transcript (pending approvals). -->
      <slot />
    </div>
    <!-- No height of its own, so showing it moves nothing. -->
    <div v-if="!atEnd" class="pointer-events-none sticky bottom-8 z-10 flex h-0 items-center justify-center">
      <UButton
        class="pointer-events-auto shadow-md"
        :color="attention ? 'primary' : 'neutral'"
        :variant="attention ? 'solid' : 'outline'"
        size="sm"
        icon="i-lucide-arrow-down"
        :label="attention ? 'Approval needed' : 'Jump to latest'"
        data-testid="jump-to-latest"
        @click="scrollToEnd"
      />
    </div>
  </div>
</template>
