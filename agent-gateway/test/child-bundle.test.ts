// The image runs forked children from one bundled file instead of the sources.
// These tests build it the way agent-gateway/Dockerfile does and start it.
import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { childEntry, scrubEnv } from "../src/ipc/supervisor.js";

test("childEntry: runs the bundle when there is one, else the source through tsx", () => {
  const source = childEntry("/nonexistent/child-entry.mjs");
  assert.match(source.path, /src\/ipc\/child-entry\.ts$/);
  assert.deepEqual(source.execArgv, ["--import", "tsx"]);
  assert.deepEqual(childEntry(source.path), { path: source.path, execArgv: [] });
});

test("the bundled child starts without a loader and answers its parent", { timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "child-bundle-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bundle = join(dir, "child-entry.mjs");
  execFileSync("npm", ["run", "build:child", "--", `--outfile=${bundle}`], { stdio: "pipe" });

  const { path, execArgv } = childEntry(bundle);
  const child = fork(path, [], { env: scrubEnv(process.env), execArgv, serialization: "json" });
  t.after(() => child.kill());
  const answer = new Promise<Record<string, unknown>>((resolve, reject) => {
    child.on("message", (m) => resolve(m as Record<string, unknown>));
    child.on("exit", (code) => reject(new Error(`child exited with ${code}`)));
  });
  // A prompt before init is refused, which shows the message loop is up.
  child.send({ kind: "prompt", runId: "r1", threadId: "t1", text: "hi" });
  const msg = await answer;
  assert.equal(msg["runId"], "r1");
  assert.equal(msg["kind"], "error");
});
