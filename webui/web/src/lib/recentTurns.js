// The gateway takes at most this much history (agent-gateway/src/history-validation.ts).
const MAX_TURNS = 100;
const MAX_BYTES = 200 * 1024;

// The newest turns that fit, starting with a user turn. Without this a long
// chat would send ever larger requests, until one is too large to be accepted.
export function recentTurns(turns) {
  const enc = new TextEncoder();
  let start = turns.length;
  let bytes = 0;
  while (start > 0 && turns.length - start < MAX_TURNS) {
    bytes += enc.encode(turns[start - 1].content).length;
    if (bytes > MAX_BYTES) break;
    start--;
  }
  if (start === 0) return turns;
  while (start < turns.length && turns[start].role !== "user") start++;
  return turns.slice(start);
}
