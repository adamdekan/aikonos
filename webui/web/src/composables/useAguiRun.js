import { ref } from "vue";
import { runAgui } from "../api/agui.js";
import { findRun, attachRun, stopRuns } from "../api/chatRuns.js";
import { useToast } from "../components/ui/useToast.js";
import { recentTurns } from "../lib/recentTurns.js";
import { uuid } from "../lib/uuid.js";
import { usePrefsStore } from "../store/prefs.js";

// The gateway sends at least a ping every 15 s. This long without a byte means
// the connection is dead, even when the browser has not noticed.
const SILENCE_MS = 45_000;
const SILENCE_CHECK_MS = 5_000;
// Waits before each attempt to pick a run up again: about a minute in all.
const RETRY_DELAYS_MS = [0, 1000, 2000, 4000, 8000, 15000, 15000, 15000];
const LOOKUP_TIMEOUT_MS = 10_000;
// A message is sent once it is saved, or after this long.
const SAVE_WAIT_MS = 5_000;
const STOP_RETRY_DELAYS_MS = [0, 1000, 2000, 4000, 8000];

// How often a growing answer is redrawn. A redraw costs more the longer the
// answer is; one per token would keep a long answer behind the stream.
const TEXT_FLUSH_MS = 100;

const LOST_ERROR = {
  // The run is over or was never received: only sending again helps.
  gone: "Connection lost — the response may be incomplete.",
  // The server cannot be reached; the run may well be going on.
  unreachable: "Connection lost. The answer may still be in progress on the server.",
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// Message-buffer helpers shared by the AG-UI run loop and delegation (both
// append transcript entries). Plain factory — not a Vue composable itself —
// so callers can share one instance via explicit arguments rather than a
// seventh composable or module-level state.
export function createMessageHelpers(messages, chatStore) {
  function addUser(text) {
    messages.value.push({ role: "user", text });
    chatStore.persist();
  }

  function addAssistant() {
    messages.value.push({ role: "assistant", text: "", tools: [], error: null });
    return messages.value[messages.value.length - 1];
  }

  function currentAssistant() {
    const last = messages.value[messages.value.length - 1];
    if (last && last.role === "assistant") return last;
    return addAssistant();
  }

  function findTool(msg, id) {
    return msg.tools.find(t => t.id === id);
  }

  return { addUser, addAssistant, currentAssistant, findTool };
}

// The AG-UI run loop: handler factory, runChat/submit, stop, and picking a run
// up again after a dropped connection, a reload or a session switch.
//
// draft: ref<string> — the composer draft; created by the caller and shared with
// useDelegation (both mutate it around a send/cancel), passed in rather than
// created here to avoid a circular composable-construction order.
// messages/chatStore/threadId/agentId: the active buffer's reactive slices.
// addUser/addAssistant/currentAssistant/findTool: message helpers (createMessageHelpers).
// onApprovalRequest: from useApprovals — starts the poll fallback itself (F37: no
// unconditional startPolling call here). scheduleOneShotPoll: from useApprovals — a
// one-time /approvals check fired on RUN_STARTED as a safety net for a dropped
// aikonos.approval.request SSE frame (F37 follow-up). stopPolling/resetApprovals:
// from useApprovals.
// maybeCreateSession/persistSessionMessages/readSavedMessages: from useSessionLifecycle.
// pendingDelegation: ref from useDelegation — submit() routes @-mention delegation there.
// pendingEnvelopeId: optional ref<string> — the inbox delegation this chat handles
// (AG-17). Every run of that chat sends it, so the delegation's limits (AG-11)
// hold for follow-up turns too, not only the first.
export function useAguiRun({
  draft,
  messages,
  chatStore,
  threadId,
  agentId,
  addUser,
  currentAssistant,
  findTool,
  onApprovalRequest,
  onApprovalResolved,
  scheduleOneShotPoll,
  stopPolling,
  resetApprovals,
  maybeCreateSession,
  persistSessionMessages,
  readSavedMessages,
  pendingDelegation,
  pendingEnvelopeId = null,
}) {
  const running = ref(false);
  const textStreaming = ref(false);  // TEXT_MESSAGE_START → TEXT_MESSAGE_END

  // True while a lost connection is being re-established (not on the first,
  // immediate attempt: that one is usually over before anyone could read it).
  const reconnecting = ref(false);

  // The run this view shows, or null. `over` is set once it has a verdict, was
  // stopped, or the view moved to another chat; nothing it still sends counts.
  // A user message is `open` until its run is over: saved with the session, it
  // tells a reloaded page that an answer is due. Its value is the turn id: the
  // server files the answer in the session itself, but only while the message
  // with that id is still open (broker/internal/broker/chat_answer.go).
  let current = null;

  function begin() {
    current = { threadId: threadId.value, messages: messages.value, runId: null, over: false, controller: null };
    running.value = true;
    textStreaming.value = false;
    return current;
  }

  const openIndex = (list) => list.findLastIndex((m) => m.role === "user" && m.open);

  function closeOpen(list) {
    for (const m of list) if (m.open) delete m.open;
  }

  // The run no longer drives this view.
  function release(run) {
    run.flushText?.();
    run.over = true;
    if (current !== run) return;
    current = null;
    running.value = false;
    textStreaming.value = false;
    reconnecting.value = false;
    stopPolling();
    resetApprovals();
  }

  function settle(run) {
    closeOpen(run.messages);
    release(run);
    chatStore.persist();
    persistSessionMessages();
  }

  function makeHandlers(run) {
    let assistantMsg = null;
    let pendingText = "";
    let flushTimer = null;

    run.flushText = () => {
      clearTimeout(flushTimer);
      flushTimer = null;
      if (!pendingText || run.over) return;
      if (!assistantMsg) assistantMsg = currentAssistant();
      assistantMsg.text += pendingText;
      pendingText = "";
    };

    function newAssistant() {
      run.messages.push({ role: "assistant", text: "", tools: [], error: null, ...(run.runId ? { runId: run.runId } : {}) });
      return run.messages[run.messages.length - 1];
    }

    function currentAssistant() {
      const last = run.messages[run.messages.length - 1];
      return last?.role === "assistant" ? last : newAssistant();
    }

    const handlers = {
      // A picked-up run is replayed from its start: drop what this page (or the
      // saved session) already has of the answer.
      onReplay() {
        run.messages.splice(openIndex(run.messages) + 1);
        textStreaming.value = false;
        reconnecting.value = false;
        resetApprovals();
      },

      onRunStarted(info) {
        run.runId = info?.runId ?? run.runId;
        assistantMsg = newAssistant();
        // Safety net for a dropped approval SSE frame — see useApprovals.
        scheduleOneShotPoll();
      },

      onTextStart() {
        if (!assistantMsg) assistantMsg = currentAssistant();
        textStreaming.value = true;
      },

      onText(delta) {
        pendingText += delta;
        if (flushTimer) return;
        // The first piece shows at once, what follows within the interval together.
        run.flushText();
        flushTimer = setTimeout(run.flushText, TEXT_FLUSH_MS);
      },

      onTextEnd() {
        // text is already accumulated; the stream is no longer producing text
        textStreaming.value = false;
      },

      onToolCall({ id, name, description }) {
        if (!assistantMsg) assistantMsg = currentAssistant();
        assistantMsg.tools.push({ id, name, description, argsJson: "", result: null, isError: false, done: false });
      },

      onToolArgs({ id, argsJson }) {
        if (!assistantMsg) assistantMsg = currentAssistant();
        const tool = findTool(assistantMsg, id);
        if (tool) tool.argsJson = argsJson;
      },

      onToolEnd(id) {
        if (!assistantMsg) return;
        const tool = findTool(assistantMsg, id);
        // done flag set to true when result arrives; toolEnd just marks it pending-done.
      },

      onToolResult({ id, content, isError }) {
        if (!assistantMsg) assistantMsg = currentAssistant();
        const tool = findTool(assistantMsg, id);
        if (tool) {
          tool.result  = content;
          tool.isError = isError;
          tool.done    = true;
        } else {
          // Result arrived without a prior TOOL_CALL_START — add an inline card.
          assistantMsg.tools.push({ id, name: id, argsJson: "", result: content, isError, done: true });
        }
      },

      // AG-07: remember the broker task the call waits on and save the session
      // now, so a reload or a reopened session finds the approval again.
      onApprovalRequest(info) {
        const tool = assistantMsg && info?.taskId && findTool(assistantMsg, info.toolCallId);
        if (tool) {
          tool.taskId = info.taskId;
          chatStore.persist();
          persistSessionMessages();
        }
        onApprovalRequest(info);
      },
      onApprovalResolved,

      onToolError(info) {
        if (!assistantMsg) assistantMsg = currentAssistant();
        const tool = findTool(assistantMsg, info.toolCallId);
        if (tool) {
          tool.result  = info.content;
          tool.isError = true;
          tool.done    = true;
        }
      },

      onUser(_val) { /* no-op */ },

      // Per-session announcement dedup lives here (display-only — activation
      // already happened server-side regardless of what the timeline shows).
      // Insert before the assistant placeholder RUN_STARTED just pushed so
      // the timeline lands between the user bubble and the reply.
      onSkillsLoaded(payload) {
        const incoming = Array.isArray(payload?.skills) ? payload.skills : [];
        if (incoming.length === 0) return;

        const seen = new Set();
        for (const m of run.messages) {
          if (m.role === "skills" && Array.isArray(m.skills)) {
            for (const s of m.skills) seen.add(`${s.name}::${s.status}`);
          }
        }
        const fresh = incoming.filter((s) => !seen.has(`${s.name}::${s.status}`));
        if (fresh.length === 0) return;

        const idx = assistantMsg ? run.messages.indexOf(assistantMsg) : -1;
        run.messages.splice(idx >= 0 ? idx : run.messages.length, 0, { role: "skills", skills: fresh });
        chatStore.persist();
      },

      // Same dedup+splice contract as onSkillsLoaded, keyed by (id, scope) — the
      // pair that identifies one concept across the three bundle scopes.
      onMemoryRecalled(payload) {
        const incoming = Array.isArray(payload?.concepts) ? payload.concepts : [];
        if (incoming.length === 0) return;

        const seen = new Set();
        for (const m of run.messages) {
          if (m.role === "memory" && Array.isArray(m.concepts)) {
            for (const c of m.concepts) seen.add(`${c.id}::${c.scope}`);
          }
        }
        const fresh = incoming.filter((c) => !seen.has(`${c.id}::${c.scope}`));
        if (fresh.length === 0) return;

        const idx = assistantMsg ? run.messages.indexOf(assistantMsg) : -1;
        run.messages.splice(idx >= 0 ? idx : run.messages.length, 0, { role: "memory", concepts: fresh });
        chatStore.persist();
      },

      // Fan-out timeline. Unlike
      // onSkillsLoaded/onMemoryRecalled (one-shot), this is two-phase: spawned
      // creates a row, completed mutates that same row in place. Correlation
      // key is `index`, scoped to one {role:"subagents"} message (a "fan-out
      // group") — indexes restart at 0 per fan-out, so the scoping rule is:
      // reuse the last subagents message unless it already has a branch at
      // this index (spawned re-using an index, or a completed whose spawn
      // frame arrived earlier in a now-closed group), in which case a fresh
      // fan-out has started and gets its own message.
      //
      // This is sound ONLY because two spawn_subagents calls in one turn can
      // never run concurrently: the tool is registered with
      // executionMode:"sequential" (agent-gateway/src/pi/tools.ts, pinned by
      // subagent-spawn-tool.test.ts), which forces pi-agent-core to serialize
      // the whole assistant turn whenever it appears. Without that, two
      // fan-outs could share one event stream and both restart indexing at 0
      // concurrently, and this index-based grouping would merge their rows.
      onSubagentSpawned(payload) {
        const { index, task, role } = payload ?? {};
        if (typeof index !== "number") return;

        const last = [...run.messages].reverse().find((m) => m.role === "subagents");
        let msg;
        if (last && !last.branches.some((b) => b.index === index)) {
          msg = last;
        } else {
          msg = { role: "subagents", branches: [] };
          const idx = assistantMsg ? run.messages.indexOf(assistantMsg) : -1;
          run.messages.splice(idx >= 0 ? idx : run.messages.length, 0, msg);
        }
        msg.branches.push({ index, task, role: role ?? null, status: "running", cost: 0 });
        chatStore.persist();
      },

      onSubagentCompleted(payload) {
        const { index, task, role, ok, failure, cost } = payload ?? {};
        if (typeof index !== "number") return;

        // Find the most recent still-open (running) branch at this index —
        // the ordinary spawned-then-completed path.
        let target = null;
        for (let i = run.messages.length - 1; i >= 0; i--) {
          const m = run.messages[i];
          if (m.role !== "subagents") continue;
          const b = m.branches.find((b) => b.index === index && b.status === "running");
          if (b) { target = b; break; }
        }

        if (target) {
          target.task = task ?? target.task;
          target.role = role ?? target.role;
          target.status = ok ? "ok" : "failure";
          target.failure = failure;
          target.cost = cost ?? 0;
        } else {
          // No matching spawned (SSE reconnect) — still render a standalone row,
          // scoped the same way onSubagentSpawned is.
          const last = [...run.messages].reverse().find((m) => m.role === "subagents");
          let msg;
          if (last && !last.branches.some((b) => b.index === index)) {
            msg = last;
          } else {
            msg = { role: "subagents", branches: [] };
            const idx = assistantMsg ? run.messages.indexOf(assistantMsg) : -1;
            run.messages.splice(idx >= 0 ? idx : run.messages.length, 0, msg);
          }
          msg.branches.push({ index, task, role: role ?? null, status: ok ? "ok" : "failure", failure, cost: cost ?? 0 });
        }
        chatStore.persist();
      },

      onStopped() {
        currentAssistant().stopped = true;
      },

      onFinished() {
        settle(run);
      },

      onError(message) {
        (assistantMsg ?? newAssistant()).error = message;
        settle(run);
      },
    };

    // Nothing a run sends after it is over may touch the view. Any other event
    // comes after the text before it, so that text is shown first.
    return Object.fromEntries(
      Object.entries(handlers).map(([name, fn]) => [name, (...args) => {
        if (run.over) return undefined;
        if (name !== "onText") run.flushText();
        return fn(...args);
      }]),
    );
  }

  // Runs one connection of `run` until it ends, breaks, falls silent or is
  // aborted. Whether the run got a verdict on it is in run.over.
  async function connect(run, open) {
    const controller = new AbortController();
    run.controller = controller;
    const aborted = new Promise((resolve) => controller.signal.addEventListener("abort", resolve, { once: true }));
    let lastByte = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - lastByte > SILENCE_MS) controller.abort();
    }, SILENCE_CHECK_MS);
    const handlers = { ...makeHandlers(run), onActivity: () => { lastByte = Date.now(); } };
    try {
      await Promise.race([open(controller.signal, handlers), aborted]);
    } catch (err) {
      if (!run.over) console.warn("chat stream broke", err);
    } finally {
      clearInterval(watchdog);
      run.flushText();
      // A connection given up on must not keep delivering beside the next one.
      controller.abort();
    }
  }

  // True when `found` is the run the open user message started, not an earlier
  // one of this chat whose answer is already here.
  function answersOpenMessage(list, found) {
    const at = openIndex(list);
    if (at >= 0 && found.turnId) return list[at].open === found.turnId;
    return at >= 0 && list[at].text === found.prompt && !list.slice(0, at).some((m) => m.runId === found.runId);
  }

  // The server may have filed the answer while this page was away. Takes it over
  // from the saved session; false when the message there still waits, too.
  async function takeSavedAnswer(run) {
    const at = openIndex(run.messages);
    const saved = await withTimeout(readSavedMessages(), LOOKUP_TIMEOUT_MS);
    if (run.over) return true;
    const asked = saved?.[at];
    if (asked?.role !== "user" || asked.open || asked.text !== run.messages[at].text || saved.length <= at + 1) return false;
    run.messages.splice(at, run.messages.length, ...saved.slice(at));
    release(run);
    chatStore.persist();
    return true;
  }

  // The connection is gone but the run may not be: find it and follow it again.
  async function follow(run) {
    let lost = "unreachable";
    for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt++) {
      if (attempt > 0) {
        reconnecting.value = true;
        await wait(RETRY_DELAYS_MS[attempt]);
      }
      if (run.over) return;
      let found;
      try {
        found = await withTimeout(findRun(run.threadId), LOOKUP_TIMEOUT_MS);
      } catch (err) {
        if (err?.status === 403 || err?.status === 404) found = null;
        else continue;
      }
      if (run.over) return;
      if (!found || !answersOpenMessage(run.messages, found)) {
        try {
          if (await takeSavedAnswer(run)) return;
        } catch {
          continue; // not known to be gone while the session cannot be read
        }
        lost = "gone";
        break;
      }
      run.runId = found.runId;
      let replayed = false;
      await connect(run, (signal, handlers) =>
        attachRun(found.runId, signal, { ...handlers, onReplay() { replayed = true; handlers.onReplay(); } }));
      if (run.over) return;
      // It worked and broke again: start over with the short waits.
      if (replayed) attempt = 0;
    }
    const last = run.messages[run.messages.length - 1];
    if (last?.role !== "assistant") run.messages.push({ role: "assistant", text: "", tools: [], error: null });
    const msg = run.messages[run.messages.length - 1];
    msg.error = LOST_ERROR[lost];
    msg.lost = lost;
    // An unreachable run stays open: a reload, or Reconnect, looks for it again.
    // The saved session is left alone then: the server may have filed the answer.
    if (lost === "gone") closeOpen(run.messages);
    release(run);
    chatStore.persist();
    if (lost === "gone") persistSessionMessages();
  }

  // Picks up the run of the chat just opened (reload, session switch), if any.
  async function resume() {
    if (current) return;
    const list = messages.value;
    const thread = threadId.value;
    if (openIndex(list) < 0) {
      // Nothing due here, but the page may have gone before the last message
      // was saved. Best effort: a failure leaves the chat as it is.
      const found = await withTimeout(findRun(thread), LOOKUP_TIMEOUT_MS).catch(() => null);
      if (found?.status !== "running" || current || messages.value !== list || list.some((m) => m.runId === found.runId)) return;
      list.push({ role: "user", text: found.prompt, open: found.turnId ?? true });
    }
    await follow(begin());
  }

  // The view shows another chat now. The run goes on in the gateway and is
  // picked up when its chat is opened again.
  function leave() {
    if (!current || current.messages === messages.value) return;
    const run = current;
    release(run);
    run.controller?.abort();
  }

  // The way on from a lost connection: look for the run again, or send the
  // message again when there is no run left.
  async function retry() {
    if (running.value) return;
    const last = messages.value[messages.value.length - 1];
    if (last?.lost === "unreachable") {
      last.error = null;
      delete last.lost;
      await follow(begin());
      return;
    }
    const at = messages.value.findLastIndex((m) => m.role === "user");
    if (at >= 0) await editAndResend(at, messages.value[at].text);
  }

  // ── stop (user-initiated) ─────────────────────────────────────────────────

  function stop() {
    const run = current;
    if (!run) return;
    // Keep the cut-off visible: a partial answer reads like a full one.
    currentAssistant().stopped = true;
    settle(run);
    void requestStop(run);
    run.controller?.abort();
  }

  // Closing the connection no longer ends the run, so ask for it, and keep
  // asking while the network is down or the run is still on its way in.
  async function requestStop(run) {
    let failed = false;
    for (const delay of STOP_RETRY_DELAYS_MS) {
      if (delay) await wait(delay);
      // A newer message in this chat has replaced the run.
      if (current?.threadId === run.threadId) return;
      try {
        const stopped = await stopRuns({ threadId: run.threadId, runId: run.runId ?? undefined });
        if (stopped > 0 || run.runId) return;
        failed = false;
      } catch (err) {
        console.warn("stop request failed", err);
        failed = true;
      }
    }
    if (failed) useToast().push("error", "Couldn't reach the server to stop the answer. It may still be running.");
  }

  // Extracted normal-chat flow. Called by submit() for the plain / skill path,
  // and by cancelDelegate() so the @-text sends as a normal prompt.
  // skillName is non-null only when invoked via the /command palette.
  async function runChat(text, skillName = null) {
    const run = begin();

    // Build history from all turns before the new user message (which addUser is
    // about to append). Slice taken before addUser so the new turn is excluded.
    const priorMessages = run.messages.slice();
    closeOpen(run.messages);
    addUser(text);
    const userMsg = run.messages[run.messages.length - 1];
    userMsg.open = uuid();
    // Sending it again must run the same skill.
    if (skillName) userMsg.skillName = skillName;
    chatStore.persist();

    // Save the message before sending it (a new conversation gets its session
    // file here): the server can only file an answer to a message that is there.
    if (chatStore.activeSessionId === null) await maybeCreateSession(text);
    else await withTimeout(persistSessionMessages(), SAVE_WAIT_MS).catch(() => {});
    if (run.over) return;

    const history = recentTurns(priorMessages
      .filter((m) => (m.role === "user" || m.role === "assistant") && m.text)
      .map((m) => ({ role: m.role, content: m.text })));

    // Per-user agent instructions (settings modal) ride every run; the gateway
    // folds them into the system prompt when the thread session is created.
    const userInstructions = usePrefsStore().chatInstructions.trim() || undefined;

    const envelopeId = pendingEnvelopeId?.value || undefined;

    await connect(run, (signal, handlers) => runAgui(
      {
        prompt: text,
        threadId: run.threadId,
        agentId: agentId.value || undefined,
        history,
        signal,
        // The run outlives this connection; stop() ends it.
        resumable: true,
        turnId: userMsg.open,
        // Spend attribution only — null
        // until maybeCreateSession above promotes the draft buffer, which is why
        // it is read after that await rather than at the top of runChat.
        ...(chatStore.activeSessionId ? { sessionId: chatStore.activeSessionId } : {}),
        ...(skillName ? { skillName } : {}),
        ...(userInstructions ? { userInstructions } : {}),
        ...(envelopeId ? { envelopeId } : {}),
      },
      handlers,
    ));

    if (!run.over) await follow(run);
  }

  // Edit a prior user message and continue the conversation from that point.
  // Everything at `index` and after (the edited user turn plus all later turns)
  // is dropped, then the edited text is re-sent — runChat rebuilds history from
  // the truncated prefix and appends the new user turn.
  async function editAndResend(index, newText) {
    if (running.value) return;
    const text = (newText ?? "").trim();
    if (!text) return;
    if (index < 0 || index >= messages.value.length) return;
    const { skillName, text: before } = messages.value[index];
    messages.value.splice(index);
    await runChat(text, text === before ? skillName : null);
  }

  // payload is either undefined (plain-text submit from Enter/Send),
  // {skillName: string} from the /command palette, or
  // {delegateTo: {userId, displayName}} (user) | {delegateTo: {groupId, displayName, memberCount}} (group)
  // from Composer @-mention. When skillName is present the gateway re-resolves and gates it server-side.
  async function submit(payload) {
    const skillName = payload?.skillName ?? null;
    const text = skillName
      ? `/${skillName}`   // display label for the user bubble when invoked via palette
      : draft.value.trim();
    if (!text || running.value) return;

    if (payload?.delegateTo) {
      // Store for the confirm modal; clear draft optimistically.
      draft.value = "";
      pendingDelegation.value = { text, target: payload.delegateTo };
      return;
    }

    draft.value = "";
    await runChat(text, skillName);
  }

  return {
    draft,
    running,
    textStreaming,
    reconnecting,
    stop,
    resume,
    leave,
    retry,
    submit,
    runChat,
    editAndResend,
  };
}
