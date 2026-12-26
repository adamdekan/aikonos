// A chat run lives in the gateway, not in the page's connection: after a reload
// or a dropped connection the page finds it by chat thread and follows it again.
import { get, post, noteAuthFailure } from "./client.js";
import { readRunStream } from "./agui.js";
import { getAccessToken } from "../auth/oidc.js";

// The caller's most recent run in this chat: { runId, status, prompt, turnId } or null.
export async function findRun(threadId) {
  const r = await get(`/chat-runs?threadId=${encodeURIComponent(threadId)}`);
  if (r?.forbidden) throw Object.assign(new Error(r.error || "forbidden"), { status: 403 });
  return r?.run ?? null;
}

// Follows a run: handlers.onReplay, then every event since its start, then the
// live ones. Throws when the run cannot be opened.
export async function attachRun(runId, signal, handlers) {
  const token = await getAccessToken();
  if (!token) throw new Error("not authenticated");
  const resp = await fetch(`/api/chat-runs/${encodeURIComponent(runId)}/stream`, {
    headers: { "Authorization": `Bearer ${token}`, "accept": "text/event-stream" },
    signal,
  });
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({}));
    noteAuthFailure(resp.status, body.error);
    throw Object.assign(new Error(body.error || `request failed (${resp.status})`), { status: resp.status });
  }
  await readRunStream(resp, handlers, { signal, replay: true });
}

// Stops the caller's live run in a chat; without a threadId, all of them.
// Returns how many were stopped.
export async function stopRuns({ threadId, runId } = {}) {
  const r = await post("/chat-runs/stop", { body: { threadId, runId } });
  return r?.stopped ?? 0;
}
