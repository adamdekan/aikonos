// LiveRunRegistry: who may find a run, what a replay holds, and that no run
// outlives its limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { EventType } from "@ag-ui/core";
import { LiveRunRegistry, REPLAY_END } from "../src/agui/live-runs.js";
import { AIKONOS_APPROVAL_REQUEST } from "../src/agui/events.js";

class FakeRaw extends EventEmitter {
  out = "";
  destroyed = false;
  ended = false;
  accepts = true;
  write(chunk: string): boolean { this.out += chunk; return this.accepts; }
  end(): void { this.ended = true; }
  destroy(): void { this.destroyed = true; this.emit("close"); }
  events(): Record<string, unknown>[] {
    return this.out.split("\n\n").filter((b) => b.startsWith("data:")).map((b) => JSON.parse(b.slice(5)));
  }
}
const asRaw = (r: FakeRaw) => r as unknown as ServerResponse;

const ALICE = { tenantId: "t1", userId: "alice" };
const text = (delta: string) => ({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: "m1", delta });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("only the owner finds, opens or stops a run", () => {
  const reg = new LiveRunRegistry();
  const run = reg.open("r1", "th1", ALICE, "hi", true);
  for (const other of [{ tenantId: "t1", userId: "bob" }, { tenantId: "t2", userId: "alice" }]) {
    assert.equal(reg.get(other, "r1"), undefined);
    assert.equal(reg.latest(other, "th1"), undefined);
    assert.equal(reg.stop(other, { runId: "r1" }), 0);
    assert.equal(reg.stop(other), 0);
  }
  assert.equal(run.ended, false);
  assert.equal(reg.latest(ALICE, "th1"), run);
  assert.equal(reg.stop(ALICE, { threadId: "th1" }), 1);
  assert.equal(run.ended, true);
  assert.equal(reg.latest(ALICE, "th1"), undefined, "a stopped run is not offered again");
});

test("a later viewer gets the log, merged text included, then the live events", () => {
  const reg = new LiveRunRegistry();
  const run = reg.open("r1", "th1", ALICE, "hi", true);
  const first = new FakeRaw();
  run.watch(asRaw(first), false);
  const original = text("Hel");
  run.publish(original);
  run.publish(text("lo"));
  first.destroy();
  run.publish(text(" there"));
  assert.equal(original.delta, "Hel", "the sender's event is not changed");

  const second = new FakeRaw();
  reg.watched(run);
  run.watch(asRaw(second), true);
  assert.deepEqual(second.events().map((e) => e.delta), ["Hello there"]);
  assert.ok(second.out.endsWith(REPLAY_END));
  run.publish(text("!"));
  assert.equal(second.events().at(-1)?.delta, "!");
  run.end();
  assert.equal(second.ended, true);
});

test("a settled approval is not replayed", () => {
  const run = new LiveRunRegistry().open("r1", "th1", ALICE, "hi", true);
  for (const id of ["a", "b"]) run.publish({ type: EventType.CUSTOM, name: AIKONOS_APPROVAL_REQUEST, value: { toolCallId: id } });
  run.forgetApproval("a");
  const raw = new FakeRaw();
  run.watch(asRaw(raw), true);
  assert.deepEqual(raw.events().map((e) => (e.value as { toolCallId: string }).toolCallId), ["b"]);
});

test("a run nobody watches ends at the limit, once, and says why", async () => {
  const reg = new LiveRunRegistry({ detachedTtlMs: 30 });
  const run = reg.open("r1", "th1", ALICE, "hi", true);
  let teardowns = 0;
  run.onTeardown(() => { teardowns++; });
  const raw = new FakeRaw();
  run.watch(asRaw(raw), false);
  await sleep(60);
  assert.equal(run.ended, false, "a watched run is not on the clock");
  raw.destroy();
  await sleep(60);
  assert.equal(run.ended, true);
  assert.equal(teardowns, 1);
  const later = new FakeRaw();
  run.watch(asRaw(later), true);
  assert.match(String(later.events().at(-1)?.message), /not open/);
});

test("picking a run up again takes it off the clock", async () => {
  const reg = new LiveRunRegistry({ detachedTtlMs: 40 });
  const run = reg.open("r1", "th1", ALICE, "hi", true);
  const raw = new FakeRaw();
  run.watch(asRaw(raw), false);
  raw.destroy();
  reg.watched(run);
  run.watch(asRaw(new FakeRaw()), true);
  await sleep(80);
  assert.equal(run.ended, false);
  run.end();
});

test("a client that did not ask for a resumable run ends it by leaving; so does a limit of 0", () => {
  for (const [reg, resumable] of [[new LiveRunRegistry(), false], [new LiveRunRegistry({ detachedTtlMs: 0 }), true]] as const) {
    const run = reg.open("r1", "th1", ALICE, "hi", resumable);
    const raw = new FakeRaw();
    run.watch(asRaw(raw), false);
    raw.destroy();
    assert.equal(run.ended, true);
    assert.equal(reg.latest(ALICE, "th1"), undefined);
  }
});

test("one user keeps at most three runs in the background; the oldest goes first", () => {
  const reg = new LiveRunRegistry();
  const runs = [1, 2, 3, 4].map((n) => {
    const run = reg.open(`r${n}`, `th${n}`, ALICE, "hi", true);
    const raw = new FakeRaw();
    run.watch(asRaw(raw), false);
    raw.destroy();
    return run;
  });
  assert.deepEqual(runs.map((r) => r.ended), [true, false, false, false]);
  reg.stop(ALICE);
});

test("a new message in the chat stops the run it replaces", () => {
  const reg = new LiveRunRegistry();
  const old = reg.open("r1", "th1", ALICE, "hi", true);
  const other = reg.open("r2", "th2", ALICE, "hi", true);
  const next = reg.open("r3", "th1", ALICE, "again", true);
  assert.equal(old.ended, true);
  assert.equal(other.ended, false);
  assert.equal(reg.latest(ALICE, "th1"), next);
});

test("a stalled viewer is dropped and the run goes on", () => {
  const reg = new LiveRunRegistry();
  const run = reg.open("r1", "th1", ALICE, "hi", true);
  const raw = new FakeRaw();
  raw.accepts = false;
  run.watch(asRaw(raw), false);
  const chunk = text("x".repeat(1024 * 1024));
  for (let i = 0; i < 5; i++) run.publish(chunk);
  assert.equal(raw.destroyed, true);
  assert.equal(run.ended, false);
  reg.stop(ALICE);
});

test("a run too large to replay ends with its last viewer", () => {
  const reg = new LiveRunRegistry();
  const run = reg.open("r1", "th1", ALICE, "hi", true);
  const raw = new FakeRaw();
  run.watch(asRaw(raw), false);
  for (let i = 0; i < 9; i++) run.publish(text("x".repeat(1024 * 1024)));
  assert.equal(run.ended, false);
  assert.equal(reg.latest(ALICE, "th1"), undefined);
  raw.destroy();
  assert.equal(run.ended, true);
});
