// Files a finished chat answer in its owner's session record.
//
// Normally the open page does that. A run outlives its page (live-runs.ts), so
// the gateway files every answer too, through SaveChatAnswer. The broker adds it
// only to the turn named in the run's answer grant and only while that turn
// still waits, so page and gateway cannot both add it or undo each other's work.
import { status } from "@grpc/grpc-js";
import type { Logger } from "pino";
import { EventType } from "@ag-ui/core";
import type { SouthClient } from "../broker/south.js";
import {
  AIKONOS_APPROVAL_REQUEST,
  AIKONOS_MEMORY_RECALLED,
  AIKONOS_RUN_STOPPED,
  AIKONOS_SKILLS_LOADED,
  AIKONOS_SUBAGENT_COMPLETED,
  AIKONOS_SUBAGENT_SPAWNED,
  AIKONOS_TOOL_ERROR,
} from "./events.js";
import type { LiveRun, RunEvent } from "./live-runs.js";

interface Tool {
  id: string; name: string; description?: string; argsJson: string;
  result: unknown; isError: boolean; done: boolean; taskId?: string;
}
interface Assistant {
  role: "assistant"; text: string; tools: Tool[]; error: string | null; runId: string; stopped?: true;
}
interface Branch { index: number; task: unknown; role: unknown; status: string; failure?: unknown; cost: unknown }
type Entry =
  | Assistant
  | { role: "skills"; skills: unknown[] }
  | { role: "memory"; concepts: unknown[] }
  | { role: "subagents"; branches: Branch[] };

/**
 * The transcript entries a run's events make: what the web console's own
 * handlers build (webui/web/src/composables/useAguiRun.js). Both sides are held
 * to test/fixtures/chat-answer.json. One difference: the console leaves out
 * skills and memories an earlier answer of the chat announced; here each answer
 * lists its own.
 */
export function answerMessages(events: readonly RunEvent[], runId: string): Entry[] {
  const out: Entry[] = [];
  let assistant: Assistant | undefined;
  const current = (): Assistant => {
    if (!assistant) {
      assistant = { role: "assistant", text: "", tools: [], error: null, runId };
      out.push(assistant);
    }
    return assistant;
  };
  // Notes about the answer stand above it.
  const note = (entry: Entry): void => {
    out.splice(assistant ? out.indexOf(assistant) : out.length, 0, entry);
  };
  const tool = (id: unknown): Tool | undefined => assistant?.tools.find((t) => t.id === id);

  for (const e of events) {
    switch (e.type) {
      case EventType.RUN_STARTED:
        current();
        break;
      case EventType.TEXT_MESSAGE_CONTENT:
        current().text += e.delta as string;
        break;
      case EventType.TOOL_CALL_START:
        current().tools.push({
          id: e.toolCallId as string,
          name: e.toolCallName as string,
          ...(e.toolDescription === undefined ? {} : { description: e.toolDescription as string }),
          argsJson: "", result: null, isError: false, done: false,
        });
        break;
      case EventType.TOOL_CALL_ARGS: {
        const t = tool(e.toolCallId);
        if (t) t.argsJson = e.delta as string;
        break;
      }
      case EventType.TOOL_CALL_RESULT: {
        const t = tool(e.toolCallId);
        if (t) Object.assign(t, { result: e.content, isError: false, done: true });
        break;
      }
      case EventType.RUN_ERROR:
        current().error = e.message as string;
        break;
      case EventType.CUSTOM:
        custom(e.name as string, (e.value ?? {}) as Record<string, unknown>);
        break;
    }
  }
  return out;

  function custom(name: string, value: Record<string, unknown>): void {
    if (name === AIKONOS_RUN_STOPPED) {
      current().stopped = true;
    } else if (name === AIKONOS_TOOL_ERROR) {
      const t = tool(value.toolCallId);
      if (t) Object.assign(t, { result: value.content, isError: true, done: true });
    } else if (name === AIKONOS_APPROVAL_REQUEST) {
      const t = tool(value.toolCallId);
      if (t && value.taskId) t.taskId = value.taskId as string;
    } else if (name === AIKONOS_SKILLS_LOADED) {
      note({ role: "skills", skills: value.skills as unknown[] });
    } else if (name === AIKONOS_MEMORY_RECALLED) {
      note({ role: "memory", concepts: value.concepts as unknown[] });
    } else if (name === AIKONOS_SUBAGENT_SPAWNED) {
      branches(value.index as number).push({
        index: value.index as number, task: value.task, role: value.role ?? null, status: "running", cost: 0,
      });
    } else if (name === AIKONOS_SUBAGENT_COMPLETED) {
      const done = { status: value.ok ? "ok" : "failure", failure: value.failure, cost: value.cost ?? 0 };
      const open = groups().flatMap((g) => g.branches).findLast((b) => b.index === value.index && b.status === "running");
      if (open) Object.assign(open, done);
      else branches(value.index as number).push({ index: value.index as number, task: value.task, role: value.role ?? null, ...done });
    }
  }

  function groups(): { role: "subagents"; branches: Branch[] }[] {
    return out.filter((m) => m.role === "subagents");
  }

  // Branch numbers restart with each fan-out: one that is taken opens a new group.
  function branches(index: number): Branch[] {
    const last = groups().at(-1);
    if (last && !last.branches.some((b) => b.index === index)) return last.branches;
    const group = { role: "subagents" as const, branches: [] as Branch[] };
    note(group);
    return group.branches;
  }
}

// Waits before each further attempt while the broker cannot be reached.
const RETRY_DELAYS_MS = [2_000, 10_000, 60_000, 300_000];

export class AnswerSaver {
  private readonly pending = new Set<Promise<void>>();
  private readonly closing = new AbortController();

  constructor(
    private readonly south: Pick<SouthClient, "saveChatAnswer">,
    private readonly log: Logger,
    private readonly retryDelaysMs: readonly number[] = RETRY_DELAYS_MS,
  ) {}

  /** Starts filing an ended run's answer. Never throws; a run without a grant has none to file. */
  save(run: LiveRun): void {
    if (!run.answerGrant) return;
    const messages = answerMessages(run.events, run.runId);
    if (messages.length === 0) return;
    const saving = this.attempt(run, Buffer.from(JSON.stringify(messages))).finally(() => this.pending.delete(saving));
    this.pending.add(saving);
  }

  /** Shutdown: waits for the attempts under way, at most ms, and starts no more. */
  async close(ms: number): Promise<void> {
    this.closing.abort();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(this.pending), new Promise((r) => { timer = setTimeout(r, ms); })]);
    clearTimeout(timer);
  }

  private async attempt(run: LiveRun, messages: Buffer): Promise<void> {
    for (let i = 0; ; i++) {
      try {
        await this.south.saveChatAnswer({ tenantId: run.owner.tenantId, answerGrant: run.answerGrant ?? "", messages });
        return;
      } catch (err) {
        const code = (err as { code?: number }).code;
        const retry = (code === status.UNAVAILABLE || code === status.DEADLINE_EXCEEDED) &&
          i < this.retryDelaysMs.length && !this.closing.signal.aborted;
        this.log.warn({ err, runId: run.runId, retry }, "chat answer could not be saved");
        if (!retry) return;
        await this.pause(this.retryDelaysMs[i]);
        if (this.closing.signal.aborted) return;
      }
    }
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.closing.signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref();
      this.closing.signal.addEventListener("abort", done);
    });
  }
}
