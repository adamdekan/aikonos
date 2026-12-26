// Filing a finished answer: what is built from a run's events, and when the
// broker is asked again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pino from "pino";
import { AnswerSaver, answerMessages } from "../src/agui/answer.js";
import { LiveRun } from "../src/agui/live-runs.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/chat-answer.json", import.meta.url), "utf8"));
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

test("a run's events make the entries the web console builds", () => {
  assert.deepEqual(plain(answerMessages(fixture.events, fixture.runId)), fixture.messages);
});

test("a stopped run is marked; one that never started still carries its error; no events make nothing", () => {
  const [stopped] = answerMessages([
    { type: "RUN_STARTED" }, { type: "CUSTOM", name: "aikonos.run.stopped", value: { runId: "r" } }, { type: "RUN_FINISHED" },
  ], "r");
  assert.equal((stopped as { stopped?: boolean }).stopped, true);
  assert.deepEqual(plain(answerMessages([{ type: "RUN_ERROR", message: "no" }], "r")),
    [{ role: "assistant", text: "", tools: [], error: "no", runId: "r" }]);
  assert.deepEqual(answerMessages([], "r"), []);
});

function endedRun(): LiveRun {
  const run = new LiveRun("r1", "th1", { tenantId: "t", userId: "alice" }, "q");
  run.answerGrant = "g";
  run.publish({ type: "RUN_STARTED" });
  return run;
}

function saver(outcomes: (number | undefined)[], delays: number[]) {
  let calls = 0;
  const south = {
    saveChatAnswer: async () => {
      const code = outcomes[calls++];
      if (code !== undefined) throw Object.assign(new Error("x"), { code });
      return { saved: true };
    },
  };
  return { answers: new AnswerSaver(south, pino({ level: "silent" }), delays), calls: () => calls };
}

const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));

test("an unreachable broker is asked again, a refusal is final", async () => {
  const back = saver([14, 4, undefined], [1, 1, 1]);
  back.answers.save(endedRun());
  await settle();
  assert.equal(back.calls(), 3);

  const refused = saver([7], [1, 1]);
  refused.answers.save(endedRun());
  await settle();
  assert.equal(refused.calls(), 1);

  const down = saver([14, 14, 14, 14], [1, 1]);
  down.answers.save(endedRun());
  await settle();
  assert.equal(down.calls(), 3);
});

test("shutdown waits for the save under way, not for a retry", async () => {
  const south = { saveChatAnswer: async () => { await settle(30); done = true; return { saved: true }; } };
  let done = false;
  const answers = new AnswerSaver(south, pino({ level: "silent" }));
  answers.save(endedRun());
  await answers.close(1_000);
  assert.equal(done, true);

  const waiting = saver([14], [60_000]);
  waiting.answers.save(endedRun());
  await settle(5);
  const before = Date.now();
  await waiting.answers.close(5_000);
  assert.ok(Date.now() - before < 1_000);
  assert.equal(waiting.calls(), 1);
});

test("a run without a grant is not saved", async () => {
  const s = saver([], []);
  const run = endedRun();
  run.answerGrant = undefined;
  s.answers.save(run);
  await settle(5);
  assert.equal(s.calls(), 0);
});
