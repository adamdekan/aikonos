// How many agent processes this container can hold. Every chat that is being
// answered needs one, so the limit follows the memory, process and CPU limits
// the container really has: give it more and it takes more chats, no setting to
// change. AIKONOS_GATEWAY_MAX_CHILDREN overrides it.
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";

const MB = 1024 * 1024;

// Measured with 30 chats at once: a child uses 125 to 170 MB and 12 threads, the
// server itself 13 threads. The figures here leave room for long
// chats and large documents.
const SERVER_BYTES = 700 * MB;
const CHILD_BYTES = 180 * MB;
const SERVER_PIDS = 80;
const CHILD_PIDS = 14;
// A child mostly waits for the model, so many share one CPU.
const CHILDREN_PER_CPU = 16;

// Backstop for a container without limits on a large host.
export const MAX_CHILDREN_CEILING = 256;

export interface ContainerLimits {
  /** Undefined = no limit. */
  memoryBytes?: number | undefined;
  pids?: number | undefined;
  cpus: number;
}

/** The number of children that fit, and what set it (for the startup log). */
export function childCapacity(limits: ContainerLimits): { maxChildren: number; limitedBy: string } {
  const candidates: Array<[string, number]> = [
    ["ceiling", MAX_CHILDREN_CEILING],
    ["memory", limits.memoryBytes === undefined ? Infinity : (limits.memoryBytes - SERVER_BYTES) / CHILD_BYTES],
    ["process limit", limits.pids === undefined ? Infinity : (limits.pids - SERVER_PIDS) / CHILD_PIDS],
    ["cpu", limits.cpus * CHILDREN_PER_CPU],
  ];
  const [limitedBy, fits] = candidates.reduce((a, b) => (b[1] < a[1] ? b : a));
  // Two, so that one member's share (half) still leaves a slot for the next.
  return { maxChildren: Math.max(2, Math.floor(fits)), limitedBy };
}

/** Reads this container's limits from cgroup v2 or v1. `root` is for tests. */
export function containerLimits(root = "/sys/fs/cgroup"): ContainerLimits {
  const read = (path: string): string | undefined => {
    try {
      return readFileSync(`${root}/${path}`, "utf8").trim();
    } catch {
      return undefined;
    }
  };
  // "max" (v2), -1 and v1's near-2^63 "unlimited" all mean no limit.
  const limit = (raw: string | undefined): number | undefined => {
    const n = Number(raw);
    return raw !== undefined && n > 0 && n < 2 ** 60 ? n : undefined;
  };
  const [quota, period] = read("cpu.max")?.split(" ") ?? [read("cpu/cpu.cfs_quota_us"), read("cpu/cpu.cfs_period_us")];
  const cpuQuota = (limit(quota) ?? Infinity) / (limit(period) ?? 100_000);
  return {
    memoryBytes: limit(read("memory.max") ?? read("memory/memory.limit_in_bytes")),
    pids: limit(read("pids.max") ?? read("pids/pids.max")),
    cpus: Math.min(availableParallelism(), cpuQuota),
  };
}
