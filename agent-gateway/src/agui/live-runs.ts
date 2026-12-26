// Live chat runs, detached from the HTTP connection that started them.
//
// A run's events go to every connected viewer and into a replay log. When the
// page reloads or its connection drops, the run keeps going; its owner opens
// GET /chat-runs/:runId/stream, gets the log from the start, then the live
// events. Two rules keep that safe:
//   - only the owner (verified tenant + subject) can find, watch or stop a run;
//   - a run nobody watches ends after detachedTtlMs, and one user can have at
//     most MAX_DETACHED_PER_USER of them. Tool gating, approvals, spend caps and
//     the LLM call budget are unchanged: they never depended on the connection.
//
// In memory, like ApprovalRegistry: a gateway restart ends the runs it held. An
// ended run's answer is filed in its session record (answer.ts).
import type { ServerResponse } from "node:http";
import { EventType } from "@ag-ui/core";
import { EventEncoder } from "@ag-ui/encoder";
import { AIKONOS_APPROVAL_REQUEST, AIKONOS_RUN_STOPPED } from "./events.js";

export interface RunOwner { tenantId: string; userId: string }
export type RunEvent = Record<string, unknown>;
export type RunStatus = "starting" | "running" | "finished";

/** Sent once the replay is complete; the client applies what came before in one step. */
export const REPLAY_END = ": replay-end\n\n";

const DEFAULT_DETACHED_TTL_MS = 15 * 60_000;
const DEFAULT_KEEP_FINISHED_MS = 30 * 60_000;
const MAX_DETACHED_PER_USER = 3;
const MAX_FINISHED_PER_USER = 10;
const MAX_VIEWERS = 8;
// A viewer that stops reading is dropped past this many unsent bytes.
const MAX_PENDING_BYTES = 4 * 1024 * 1024;
// Past this a run can no longer be replayed, so it ends with its last viewer.
const MAX_LOG_BYTES = 8 * 1024 * 1024;
const MAX_FINISHED_BYTES = 128 * 1024 * 1024;

const encoder = new EventEncoder();
const encode = (event: RunEvent): string => encoder.encode(event as never);

interface Hooks {
  /** The last viewer left a run that is still going. */
  onUnwatched?: () => void;
  onEnd?: () => void;
}

export class LiveRun {
  status: RunStatus = "starting";
  replayable = true;
  logBytes = 0;
  unwatchedSince = 0;
  /** Lets the ended run's answer be filed (AnswerSaver); absent: it is not. */
  answerGrant?: string;
  private log: RunEvent[] = [];
  private readonly viewers = new Map<ServerResponse, { pending: number }>();
  private teardown: (() => void) | undefined;

  constructor(
    readonly runId: string,
    readonly threadId: string,
    readonly owner: RunOwner,
    readonly prompt: string,
    private readonly hooks: Hooks = {},
    /** The user message this run answers, as the page that sent it named it. */
    readonly turnId?: string,
  ) {}

  /** What a viewer is replayed; empty once the run is no longer replayable. */
  get events(): readonly RunEvent[] { return this.log; }
  get ended(): boolean { return this.status === "finished"; }
  get watched(): boolean { return this.viewers.size > 0; }

  /** Releases what the run holds (child, approvals, branches). Runs once, when the run ends. */
  onTeardown(fn: () => void): void {
    this.teardown = fn;
  }

  /** Adds an event to the replay log. Consecutive text deltas become one. */
  record(event: RunEvent): void {
    if (this.ended || !this.replayable) return;
    const last = this.log[this.log.length - 1];
    if (
      event.type === EventType.TEXT_MESSAGE_CONTENT &&
      last?.type === EventType.TEXT_MESSAGE_CONTENT &&
      last.messageId === event.messageId
    ) {
      last.delta = `${last.delta as string}${event.delta as string}`;
      this.logBytes += Buffer.byteLength(event.delta as string);
    } else {
      // A copy: the merge above must not change an event its sender still holds.
      this.log.push({ ...event });
      this.logBytes += Buffer.byteLength(JSON.stringify(event));
    }
    if (this.logBytes > MAX_LOG_BYTES) {
      this.replayable = false;
      this.log = [];
      this.logBytes = 0;
      if (!this.watched) this.hooks.onUnwatched?.();
    }
  }

  /** A settled approval is not asked again on replay. */
  forgetApproval(toolCallId: string): void {
    this.log = this.log.filter(
      (e) => !(e.name === AIKONOS_APPROVAL_REQUEST && (e.value as { toolCallId?: string })?.toolCallId === toolCallId),
    );
  }

  /** Sends one encoded chunk to every viewer. */
  broadcast(chunk: string): void {
    if (this.ended) return;
    for (const [raw, viewer] of this.viewers) {
      if (raw.write(chunk)) continue;
      viewer.pending += Buffer.byteLength(chunk);
      // The 'close' this causes removes the viewer; the run goes on.
      if (viewer.pending > MAX_PENDING_BYTES) raw.destroy();
    }
  }

  publish(event: RunEvent): void {
    this.record(event);
    this.broadcast(encode(event));
  }

  canWatch(): boolean {
    return this.replayable && this.viewers.size < MAX_VIEWERS;
  }

  /** Connects a response whose SSE headers are sent. replay: send the log first. */
  watch(raw: ServerResponse, replay: boolean): void {
    const viewer = { pending: 0 };
    this.viewers.set(raw, viewer);
    raw.on("drain", () => { viewer.pending = 0; });
    raw.on("close", () => this.leave(raw));
    if (replay && !raw.destroyed) {
      for (const event of this.log) raw.write(encode(event));
      raw.write(REPLAY_END);
    }
    if (this.ended) raw.end();
    // Gone before this ran: its 'close' has already fired.
    else if (raw.destroyed) this.leave(raw);
  }

  private leave(raw: ServerResponse): void {
    if (!this.viewers.delete(raw)) return;
    if (this.ended || this.watched) return;
    this.unwatchedSince = Date.now();
    this.hooks.onUnwatched?.();
  }

  /** Ends the run: closes the viewers, releases what it holds. Idempotent. */
  end(): void {
    if (this.ended) return;
    this.status = "finished";
    for (const raw of this.viewers.keys()) raw.end();
    this.teardown?.();
    this.hooks.onEnd?.();
  }

  fail(message: string): void {
    if (this.ended) return;
    this.publish({ type: EventType.RUN_ERROR, message });
    this.end();
  }

  /** Stopped on request: viewers see "stopped", not an error. */
  stop(): void {
    if (this.ended) return;
    this.publish({ type: EventType.CUSTOM, name: AIKONOS_RUN_STOPPED, value: { runId: this.runId } });
    this.publish({ type: EventType.RUN_FINISHED, threadId: this.threadId, runId: this.runId });
    this.end();
  }
}

export interface LiveRunOptions {
  /** How long a run goes on with nobody watching. 0: it ends with its connection. */
  detachedTtlMs?: number;
  /** How long a finished run stays available for replay. */
  keepFinishedMs?: number;
  /** Called once for every resumable run that ends and can still be replayed. */
  onEnded?: (run: LiveRun) => void;
}

export class LiveRunRegistry {
  // Insertion order is start order.
  private readonly runs = new Map<string, LiveRun>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly detachedTtlMs: number;
  private readonly keepFinishedMs: number;
  private readonly onEnded?: (run: LiveRun) => void;

  constructor(opts: LiveRunOptions = {}) {
    this.detachedTtlMs = opts.detachedTtlMs ?? DEFAULT_DETACHED_TTL_MS;
    this.keepFinishedMs = opts.keepFinishedMs ?? DEFAULT_KEEP_FINISHED_MS;
    this.onEnded = opts.onEnded;
  }

  /**
   * Starts a run. resumable is the client's request to keep it across a lost
   * connection; without it (the Windows app, other clients) the run ends when
   * its connection closes, as it always did.
   */
  open(runId: string, threadId: string, owner: RunOwner, prompt: string, resumable: boolean, turnId?: string): LiveRun {
    if (!resumable || this.detachedTtlMs === 0) {
      const run: LiveRun = new LiveRun(runId, threadId, owner, prompt, { onUnwatched: () => run.end() });
      run.replayable = false;
      return run;
    }
    // A new message replaces whatever still ran in that chat.
    this.stop(owner, { threadId });
    const run: LiveRun = new LiveRun(runId, threadId, owner, prompt, {
      onUnwatched: () => this.unwatched(run),
      onEnd: () => this.ended(run),
    }, turnId);
    this.runs.set(runId, run);
    return run;
  }

  /** The owner's run by id; someone else's is the same as an unknown one. */
  get(owner: RunOwner, runId: string): LiveRun | undefined {
    const run = this.runs.get(runId);
    return run && sameOwner(run.owner, owner) ? run : undefined;
  }

  /** The owner's most recent run in a chat, if it can be replayed. */
  latest(owner: RunOwner, threadId: string): LiveRun | undefined {
    return this.ofOwner(owner).filter((r) => r.threadId === threadId && r.replayable).at(-1);
  }

  /** Stops the owner's live runs that match; returns how many. A stopped run is not kept. */
  stop(owner: RunOwner, match: { threadId?: string; runId?: string } = {}): number {
    const live = this.ofOwner(owner).filter(
      (r) => !r.ended && (!match.threadId || r.threadId === match.threadId) && (!match.runId || r.runId === match.runId),
    );
    for (const run of live) {
      run.stop();
      this.discard(run);
    }
    return live.length;
  }

  /** Shutdown: every live run ends and its viewers are told. */
  failAll(message: string): void {
    for (const run of [...this.runs.values()]) {
      run.fail(message);
      this.discard(run);
    }
  }

  discard(run: LiveRun): void {
    this.setTimer(run, undefined);
    this.runs.delete(run.runId);
  }

  /** A viewer connected: the run is no longer on the clock. */
  watched(run: LiveRun): void {
    if (!run.ended) this.setTimer(run, undefined);
  }

  private unwatched(run: LiveRun): void {
    if (!run.replayable) {
      run.end();
      return;
    }
    const minutes = Math.max(1, Math.round(this.detachedTtlMs / 60_000));
    this.setTimer(run, setTimeout(() => {
      run.fail(`Stopped: this chat was not open for ${minutes} minute${minutes === 1 ? "" : "s"}.`);
    }, this.detachedTtlMs));
    const detached = this.ofOwner(run.owner)
      .filter((r) => !r.ended && !r.watched && r.unwatchedSince > 0)
      .sort((a, b) => a.unwatchedSince - b.unwatchedSince);
    for (const old of detached.slice(0, Math.max(0, detached.length - MAX_DETACHED_PER_USER))) {
      old.fail(`Stopped: more than ${MAX_DETACHED_PER_USER} chats were running in the background.`);
    }
  }

  private ended(run: LiveRun): void {
    if (!run.replayable) {
      this.discard(run);
      return;
    }
    this.onEnded?.(run);
    this.setTimer(run, setTimeout(() => this.discard(run), this.keepFinishedMs));
    const mine = this.ofOwner(run.owner).filter((r) => r.ended);
    for (const old of mine.slice(0, Math.max(0, mine.length - MAX_FINISHED_PER_USER))) this.discard(old);
    const finished = [...this.runs.values()].filter((r) => r.ended);
    let bytes = finished.reduce((sum, r) => sum + r.logBytes, 0);
    for (const old of finished) {
      if (bytes <= MAX_FINISHED_BYTES) break;
      bytes -= old.logBytes;
      this.discard(old);
    }
  }

  private ofOwner(owner: RunOwner): LiveRun[] {
    return [...this.runs.values()].filter((r) => sameOwner(r.owner, owner));
  }

  // One timer per run: the detached limit while it runs, then the retention.
  private setTimer(run: LiveRun, timer: NodeJS.Timeout | undefined): void {
    clearTimeout(this.timers.get(run.runId));
    this.timers.delete(run.runId);
    if (!timer) return;
    timer.unref();
    this.timers.set(run.runId, timer);
  }
}

function sameOwner(a: RunOwner, b: RunOwner): boolean {
  return a.tenantId === b.tenantId && a.userId === b.userId;
}
