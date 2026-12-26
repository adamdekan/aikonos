<script setup>
import { nextTick, ref, watch } from "vue";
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
const emit = defineEmits(["reply", "edit"]);

const { push: toast } = useToast();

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

// Scroll to bottom after new messages.
watch(
  () => props.messages,
  async () => {
    await nextTick();
    const container = document.querySelector(".message-list");
    if (container) container.scrollTop = container.scrollHeight;
  },
  { deep: true }
);
</script>

<template>
  <div class="message-list scroll-min min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6" v-autoscroll>
    <div class="message-list-inner mx-auto flex w-full max-w-3xl flex-col gap-4">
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
  </div>
</template>
