<script setup>
import SelectField from "./ui/SelectField.vue";
import { ref, computed, watch } from "vue";
import { useRouter } from "vue-router";
import Modal from "./ui/Modal.vue";
import FormField from "./ui/FormField.vue";
import { runWorkflow, runWorkflowStream, rateWorkflow } from "../api/workflows.js";
import { writeSession } from "../api/sessions.js";
import { uuid } from "../lib/uuid.js";
import { useSessionsStore } from "../store/sessions.js";

const props = defineProps({
  // The whole workflow row merged with the fetched version, plus a parsed
  // `definition` (from definitionJson) — only lineageId/name/version/definition
  // are read below; definition has { inputs: [{ name, default? }] }
  workflow: { type: Object, default: null },
  visible: { type: Boolean, default: false },
});

const emit = defineEmits(["close"]);

const router = useRouter();
const sessionsStore = useSessionsStore();

// ── state ──
const inputValues = ref({});
const running = ref(false);
const runResult = ref(null);   // { ok, result, error } from bridge.runWorkflow
const runError = ref(null);
// Live per-step progress while a streamed run is in flight. Seeded pending from
// the definition steps; each `step` SSE event flips one to done/failed by index.
const liveSteps = ref([]);

const rating = ref(null);      // "RATING_SUCCESS" | "RATING_BAD"
const ratingNote = ref("");
const ratingPending = ref(false);
const ratingDone = ref(false);
const ratingError = ref(null);

// Maps a top-level schema hint to an input widget. Only `enum` and top-level
// `type` (boolean/number/integer) are honoured — not a JSON-Schema engine.
// enum wins over type so `{type:"string", enum:[…]}` renders a select.
function widgetFor(inp) {
  if (Array.isArray(inp.schema?.enum)) return "enum";
  const t = inp.schema?.type;
  if (t === "boolean") return "boolean";
  if (t === "number" || t === "integer") return "number";
  return "text";
}

// An input with no declared default is required.
function isRequired(inp) {
  return inp.default === undefined || inp.default === null;
}

// A boolean has a concrete value at all times (checkbox); others count as
// filled only when non-blank.
function hasValue(inp) {
  if (widgetFor(inp) === "boolean") return true;
  const v = inputValues.value[inp.name];
  return v !== undefined && v !== null && String(v).trim() !== "";
}

// Run is blocked while any required input is empty.
const canRun = computed(() =>
  (props.workflow?.definition?.inputs ?? []).every((inp) => !isRequired(inp) || hasValue(inp)),
);

// Initialise input fields from the workflow definition whenever the modal opens
// or the workflow changes.
watch(
  () => [props.workflow, props.visible],
  () => {
    if (!props.visible || !props.workflow) return;
    const inputs = props.workflow.definition?.inputs ?? [];
    const values = {};
    for (const inp of inputs) {
      values[inp.name] = inp.default ?? (widgetFor(inp) === "boolean" ? false : "");
    }
    inputValues.value = values;
    liveSteps.value = [];
    running.value = false;
    runResult.value = null;
    runError.value = null;
    rating.value = null;
    ratingNote.value = "";
    ratingPending.value = false;
    ratingDone.value = false;
    ratingError.value = null;
  },
  { immediate: true },
);

// Renders a step's output for display. Strings pass through; for tool steps,
// objects that carry a text `content` field (doc.read / web.fetch results)
// render as that content; anything else is pretty-printed JSON. Avoids the
// "[object Object]" a bare String() produces on a structured tool result.
// The `.content` shortcut is scoped to kind:"tool" — a reason step's
// output_schema can legitimately carry its own top-level `content` field
// alongside other fields, and collapsing to just that field would silently
// hide the rest of the object.
function renderStepOutput(output, kind) {
  if (output === null || output === undefined) return "";
  if (typeof output === "string") return output;
  if (kind === "tool" && typeof output === "object" && typeof output.content === "string") {
    return output.content;
  }
  try {
    return JSON.stringify(output, null, 2);
  } catch {
    return String(output);
  }
}

// Shared step label: reason steps have no skill id, so they render as "reason".
function stepLabel(step) {
  return step.kind === "reason" ? "reason" : step.skill;
}

// Defensive cap on the raw step output stored per tool entry. store/chat.js
// truncates results to 2 KB for localStorage anyway; this keeps the in-memory
// session record bounded too (a scraped web page or generated script can be
// tens of KB).
const RESULT_STORE_CAP = 4096;
// Cap for compacted non-text output (JSON dumps). Text answers are never cut —
// a workflow whose last step produces prose IS the deliverable.
const FINAL_LINE_CAP = 300;
// Object fields that carry a workflow's textual answer, in preference order.
const TEXT_ANSWER_KEYS = ["content", "text", "summary", "answer", "message"];

function truncate(text, max) {
  const t = String(text ?? "");
  return t.length > max ? t.slice(0, max) + "…" : t;
}

function humanSize(bytes) {
  if (typeof bytes !== "number" || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Summarises the run's final step. Text answers (string output, or an object's
// text-answer field) pass through in full — they are the deliverable. Objects
// that name a written file collapse to "Created <path>"; anything else renders
// compactly. Raw output lives on the tool entries, not here.
function finalResultLine(step) {
  if (!step) return "";
  const out = step.output;
  if (typeof out === "string") return out;
  if (out && typeof out === "object") {
    const key = TEXT_ANSWER_KEYS.find((k) => typeof out[k] === "string" && out[k].trim());
    if (key) return out[key];
    if (typeof out.path === "string") {
      const size = humanSize(out.size);
      return size ? `Created ${out.path} (${size})` : `Created ${out.path}`;
    }
  }
  return truncate(renderStepOutput(out, step.kind), FINAL_LINE_CAP);
}

// Compact completion message for the persisted chat session. The raw output of
// every step used to be concatenated here (tens of KB of scraped text / a full
// generated script dumped into the assistant bubble); it now lives on the
// tools[] entries, behind the debug ToolCard. The visible text is just the
// workflow name + step count and a one-line final result (or the failure).
function buildAssistantText(result) {
  const steps = result.result?.steps ?? [];
  const count = steps.length;
  const header = `${props.workflow.name} — ${count} step${count === 1 ? "" : "s"}`;

  // A denied/failed step halts the run — describe it instead of a final result.
  const failed = steps.find((s) => !s.allowed || s.error);
  if (failed) {
    const n = (failed.stepIndex ?? steps.indexOf(failed)) + 1;
    const verb = failed.allowed ? "failed" : "was denied";
    const reason = failed.denyReason ?? failed.error ?? "";
    return `${header}\n\nStep ${n} (${stepLabel(failed)}) ${verb}: ${reason}`;
  }

  const line = finalResultLine(steps[steps.length - 1]);
  return line ? `${header}\n\n${line}` : header;
}

// Builds a Chat.vue-compatible session record from a completed run result.
// Each step becomes one tool entry in the assistant message (same shape as
// onToolCall + onToolResult produce during a live chat session), and the
// assistant text carries the rendered run output so it is visible in chat.
function buildWorkflowSession(result, id) {
  const steps = result.result?.steps ?? [];
  const now = new Date().toISOString();
  const inputSummary = Object.entries(inputValues.value)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  const invocationText = inputSummary
    ? `${props.workflow.name} (${inputSummary})`
    : props.workflow.name;

  const tools = steps.map((step, i) => ({
    id:       `wf-step-${i}`,
    name:     stepLabel(step),
    argsJson: JSON.stringify(step.resolvedArgs ?? {}),
    result:   truncate(
      step.allowed
        ? renderStepOutput(step.output, step.kind)
        : (step.denyReason ?? "denied"),
      RESULT_STORE_CAP,
    ),
    isError:  !step.allowed || !!step.error,
    done:     true,
  }));

  return {
    id,
    title:       props.workflow.name,
    agent_id:    null,
    agent_name:  null,
    pinned:      false,
    pinned_at:   null,
    created_at:  now,
    updated_at:  now,
    thread_id:   uuid(),
    first_message: invocationText,
    source:      "workflow",
    messages: [
      { role: "user",      text: invocationText },
      { role: "assistant", text: buildAssistantText(result), tools, error: null },
    ],
  };
}

// Persists the session record and updates the store's reactive list, then
// navigates to the session. Fire-and-forget inside submit — errors are warned
// so a persistence failure never blocks the result view or the rating UI.
async function persistAndNavigate(record) {
  try {
    await writeSession(record);
    await sessionsStore.upsertFromRecord(record);
    router.push({ path: "/chat", query: { session: record.id } });
  } catch (err) {
    console.warn("[RunWorkflowModal] persistAndNavigate failed — session may not appear in sidebar:", err);
    // swallow — result view and rating remain accessible regardless
  }
}

// Settles a completed run into the result view (+ session persist on success).
// Shared by the streaming and blocking-fallback paths.
function finishRun(result, sessionId) {
  runResult.value = result;
  if (result.ok) {
    // persist + navigate without awaiting so rating UI renders immediately
    persistAndNavigate(buildWorkflowSession(result, sessionId));
  }
}

async function submit() {
  if (running.value || !props.workflow || !canRun.value) return;
  running.value = true;
  runError.value = null;
  runResult.value = null;
  // Minted before the run, not when the record is built: the id is sent with the
  // run so the reason steps' LLM usage — a workflow's entire LLM cost — is
  // attributed to the session this run will be filed under. Deriving it
  // afterwards would leave that usage unattributed and the usage strip at zero.
  const sessionId = uuid();
  // Seed the live list pending from the definition; step events flip by index.
  liveSteps.value = (props.workflow.definition?.steps ?? []).map((s) => ({
    skill: stepLabel(s),
    status: "pending",
    denyReason: "",
  }));
  const inputs = { ...inputValues.value };
  const lineageId = props.workflow.lineageId;
  try {
    const result = await runWorkflowStream(lineageId, inputs, {
      onStep: (ev) => {
        const s = liveSteps.value[ev.index];
        if (!s) return;
        s.status = ev.ok ? "done" : "failed";
        if (ev.skill) s.skill = ev.skill;
        s.denyReason = ev.denyReason ?? "";
      },
      sessionId,
    });
    finishRun(result, sessionId);
  } catch {
    // Stream errored / proxy stripped SSE / no result frame — fall back to the
    // blocking POST once and render as before.
    try {
      finishRun(await runWorkflow(lineageId, inputs, sessionId), sessionId);
    } catch (err) {
      runError.value = err?.message ?? "Run failed";
    }
  } finally {
    running.value = false;
  }
}

async function submitRating() {
  if (ratingPending.value || !rating.value || !props.workflow) return;
  ratingPending.value = true;
  ratingError.value = null;
  try {
    await rateWorkflow(props.workflow.lineageId, {
      version: props.workflow.version ?? 0,
      rating: rating.value,
      note: ratingNote.value,
    });
    ratingDone.value = true;
  } catch (err) {
    ratingError.value = err?.message ?? "Rating failed";
  } finally {
    ratingPending.value = false;
  }
}

function close() {
  emit("close");
}
</script>

<template>
  <Modal class="run-modal" :open="visible && !!workflow" :title="workflow?.name ?? ''" @close="close">
    <!-- Input form + preview — only shown before a run completes -->
    <template v-if="workflow && !runResult">
      <!-- Live per-step progress while the streamed run is in flight -->
      <section v-if="running" class="flex flex-col gap-2" data-testid="run-progress">
        <h3 class="text-sm font-semibold">Running…</h3>
        <ol
          v-if="liveSteps.length > 0"
          class="flex flex-col divide-y divide-default rounded-lg border border-default"
        >
          <li
            v-for="(s, i) in liveSteps"
            :key="i"
            :class="[
              'flex flex-wrap items-center gap-2 px-3 py-2 text-sm',
              { 'step-ok': s.status === 'done', 'step-denied': s.status === 'failed' },
            ]"
            data-testid="live-step"
          >
            <span class="w-5 text-muted tabular-nums">{{ i + 1 }}</span>
            <span class="font-mono text-xs">{{ s.skill }}</span>
            <UIcon
              v-if="s.status === 'done'"
              name="i-lucide-check"
              class="ms-auto size-4 text-success"
            />
            <UIcon
              v-else-if="s.status === 'failed'"
              name="i-lucide-x"
              class="ms-auto size-4 text-error"
            />
            <UIcon
              v-else
              name="i-lucide-loader-circle"
              class="ms-auto size-4 animate-spin text-muted"
            />
            <span v-if="s.status === 'failed' && s.denyReason" class="w-full text-xs text-error">{{
              s.denyReason
            }}</span>
          </li>
        </ol>
        <p v-else class="text-sm text-muted">Executing…</p>
      </section>
      <template v-else>
        <!-- Preview: steps and required skills from the definition -->
        <section class="flex flex-col gap-4" data-testid="run-preview">
          <div
            v-if="(workflow.definition?.steps ?? []).length > 0"
            class="flex flex-col gap-2"
            data-testid="preview-steps"
          >
            <h3 class="text-sm font-semibold">Steps</h3>
            <ol class="flex flex-col divide-y divide-default rounded-lg border border-default">
              <li
                v-for="(step, i) in workflow.definition.steps"
                :key="i"
                class="flex items-center gap-2 px-3 py-1.5 text-sm"
              >
                <span class="w-5 text-muted tabular-nums">{{ i + 1 }}</span>
                <span class="font-mono text-xs">{{ step.skill }}</span>
              </li>
            </ol>
          </div>
          <div
            v-if="(workflow.definition?.requires ?? []).length > 0"
            class="flex flex-col gap-2"
            data-testid="preview-requires"
          >
            <h3 class="text-sm font-semibold">Requires</h3>
            <div class="flex flex-wrap gap-1.5">
              <UBadge v-for="req in workflow.definition.requires" :key="req" class="font-mono">
                {{ req }}
              </UBadge>
            </div>
          </div>
        </section>
        <section class="flex flex-col gap-3" data-testid="run-inputs">
          <template v-if="(workflow.definition?.inputs ?? []).length > 0">
            <template v-for="inp in workflow.definition.inputs" :key="inp.name">
              <UCheckbox
                v-if="widgetFor(inp) === 'boolean'"
                v-model="inputValues[inp.name]"
                :label="inp.name"
                :data-testid="`input-${inp.name}`"
              />
              <UFormField v-else>
                <template #label>
                  {{ inp.name
                  }}<span v-if="isRequired(inp)" class="req-marker text-error" aria-hidden="true"> *</span>
                </template>
                <SelectField
                  v-if="widgetFor(inp) === 'enum'"
                  v-model="inputValues[inp.name]"
                  :data-testid="`input-${inp.name}`"
                  :items="inp.schema.enum.map((opt) => ({ label: String(opt), value: opt }))"
                  class="w-full"
                />
                <UInput
                  v-else-if="widgetFor(inp) === 'number'"
                  v-model.number="inputValues[inp.name]"
                  class="w-full"
                  type="number"
                  :placeholder="String(inp.default ?? '')"
                  :data-testid="`input-${inp.name}`"
                />
                <UInput
                  v-else
                  v-model="inputValues[inp.name]"
                  class="w-full"
                  :placeholder="String(inp.default ?? '')"
                  :data-testid="`input-${inp.name}`"
                />
              </UFormField>
            </template>
          </template>
          <p v-else class="text-sm text-muted">No inputs required.</p>
        </section>
      </template>
      <p v-if="runError" class="text-sm text-error" role="alert" data-testid="run-error">{{ runError }}</p>
    </template>
    <!-- Run result -->
    <template v-else-if="runResult">
      <section class="flex flex-col gap-3" data-testid="run-result">
        <UBadge
          size="md"
          class="self-start"
          :color="runResult.ok ? 'success' : 'error'"
          :icon="runResult.ok ? 'i-lucide-check' : 'i-lucide-x'"
          data-testid="result-status"
        >
          {{ runResult.ok ? "Completed" : "Failed" }}
        </UBadge>
        <p v-if="runResult.error" class="text-sm text-error" data-testid="result-error">
          {{ runResult.error }}
        </p>
        <!-- Per-step outcomes -->
        <template v-if="runResult.result">
          <p v-if="runResult.result.halted" class="text-sm text-warning" data-testid="result-halted">
            Halted at step {{ runResult.result.haltedAtStep + 1 }}: {{ runResult.result.haltReason }}
          </p>
          <ol
            v-if="(runResult.result.steps ?? []).length > 0"
            class="flex flex-col divide-y divide-default rounded-lg border border-default"
          >
            <li
              v-for="(step, i) in runResult.result.steps"
              :key="i"
              :class="[
                'flex flex-wrap items-center gap-2 px-3 py-2 text-sm',
                step.allowed ? 'step-ok' : 'step-denied',
              ]"
              data-testid="step-item"
            >
              <span class="w-5 text-muted tabular-nums">{{ i + 1 }}</span>
              <span class="font-mono text-xs">{{ step.skill ?? step.toolName ?? "" }}</span>
              <UIcon
                :name="step.allowed ? 'i-lucide-check' : 'i-lucide-x'"
                :class="['ms-auto size-4', step.allowed ? 'text-success' : 'text-error']"
              />
              <span v-if="!step.allowed" class="w-full text-xs text-error">{{ step.denyReason }}</span>
            </li>
          </ol>
        </template>
      </section>
      <!-- Rating — shown after run; hidden once rated -->
      <section v-if="!ratingDone" class="flex flex-col gap-2" data-testid="rating-section">
        <p class="text-sm font-semibold">How did it go?</p>
        <div class="flex gap-2">
          <UButton
            icon="i-lucide-thumbs-up"
            label="Good"
            :color="rating === 'RATING_SUCCESS' ? 'primary' : 'neutral'"
            :variant="rating === 'RATING_SUCCESS' ? 'solid' : 'outline'"
            :aria-pressed="rating === 'RATING_SUCCESS'"
            data-testid="btn-rate-success"
            @click="rating = 'RATING_SUCCESS'"
          />
          <UButton
            icon="i-lucide-thumbs-down"
            label="Bad"
            :color="rating === 'RATING_BAD' ? 'primary' : 'neutral'"
            :variant="rating === 'RATING_BAD' ? 'solid' : 'outline'"
            :aria-pressed="rating === 'RATING_BAD'"
            data-testid="btn-rate-bad"
            @click="rating = 'RATING_BAD'"
          />
        </div>
        <UTextarea
          v-if="rating"
          v-model="ratingNote"
          class="w-full"
          placeholder="Optional note…"
          aria-label="Note"
          :rows="2"
          data-testid="rating-note"
        />
        <p v-if="ratingError" class="text-sm text-error" role="alert" data-testid="rating-error">
          {{ ratingError }}
        </p>
      </section>
      <div v-else class="flex items-center gap-1.5 text-sm text-success" data-testid="rating-done">
        <UIcon name="i-lucide-check" class="size-4" />
        Rating saved.
      </div>
    </template>
    <template #footer>
      <template v-if="!runResult">
        <UButton color="neutral" variant="ghost" :disabled="running" label="Cancel" @click="close" />
        <UButton
          icon="i-lucide-circle-play"
          :loading="running"
          :disabled="running || !canRun"
          :aria-busy="running"
          data-testid="btn-run"
          :label="running ? 'Running…' : 'Run'"
          @click="submit"
        />
      </template>
      <template v-else-if="!ratingDone">
        <UButton color="neutral" variant="ghost" label="Skip" @click="close" />
        <UButton
          :loading="ratingPending"
          :disabled="!rating || ratingPending"
          :aria-busy="ratingPending"
          data-testid="btn-submit-rating"
          :label="ratingPending ? 'Saving…' : 'Submit rating'"
          @click="submitRating"
        />
      </template>
      <UButton v-else label="Close" @click="close" />
    </template>
  </Modal>
</template>
