import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { childCapacity, containerLimits, MAX_CHILDREN_CEILING } from "../src/ipc/capacity.js";

const GB = 1024 ** 3;

test("childCapacity: grows with the container and is held by its tightest limit", () => {
  assert.deepEqual(childCapacity({ memoryBytes: 4 * GB, pids: 512, cpus: 2 }), { maxChildren: 18, limitedBy: "memory" });
  assert.deepEqual(childCapacity({ memoryBytes: 16 * GB, pids: 512, cpus: 8 }), { maxChildren: 30, limitedBy: "process limit" });
  assert.deepEqual(childCapacity({ memoryBytes: 16 * GB, pids: 4096, cpus: 8 }), { maxChildren: 87, limitedBy: "memory" });
  assert.deepEqual(childCapacity({ memoryBytes: 16 * GB, pids: 4096, cpus: 2 }), { maxChildren: 32, limitedBy: "cpu" });
});

test("childCapacity: never below two, never above the ceiling", () => {
  assert.equal(childCapacity({ memoryBytes: GB / 2, pids: 50, cpus: 0.5 }).maxChildren, 2);
  assert.deepEqual(childCapacity({ cpus: 128 }), { maxChildren: MAX_CHILDREN_CEILING, limitedBy: "ceiling" });
});

test("containerLimits: reads cgroup v2 and v1, and knows what unlimited looks like", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cgroup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cgroup = (name: string, files: Record<string, string>): string => {
    for (const [path, text] of Object.entries(files)) {
      const file = join(root, name, path);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, `${text}\n`);
    }
    return join(root, name);
  };
  const cpus = availableParallelism();
  assert.deepEqual(containerLimits(cgroup("v2", { "memory.max": "4294967296", "pids.max": "512", "cpu.max": "50000 100000" })),
    { memoryBytes: 4 * GB, pids: 512, cpus: 0.5 });
  assert.deepEqual(containerLimits(cgroup("v2-open", { "memory.max": "max", "pids.max": "max", "cpu.max": "max 100000" })),
    { memoryBytes: undefined, pids: undefined, cpus });
  assert.deepEqual(
    containerLimits(cgroup("v1", {
      "memory/memory.limit_in_bytes": "9223372036854771712", "pids/pids.max": "512", "cpu/cpu.cfs_quota_us": "-1", "cpu/cpu.cfs_period_us": "100000",
    })),
    { memoryBytes: undefined, pids: 512, cpus });
  assert.deepEqual(containerLimits(join(root, "none")), { memoryBytes: undefined, pids: undefined, cpus });
});
