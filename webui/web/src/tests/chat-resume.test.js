// A chat run outlives the page's connection: dropped and silent connections,
// reload, session switch, and Stop. Chat.vue with the real stream reader; only
// the network is a fake gateway.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import { readFileSync } from "node:fs";
import { useChatStore } from "../store/chat.js";
import Chat from "../views/Chat.vue";
import ChatMessages from "../components/MessageList.vue";
import Composer from "../components/Composer.vue";

vi.mock("vue-stream-markdown", () => ({
  Markdown: { props: ["content"], template: "<span>{{ content }}</span>" },
}));
vi.mock("vue-stream-markdown/index.css", () => ({}));
vi.mock("../auth/oidc.js", () => ({ getAccessToken: async () => "tok", endSession: vi.fn() }));

const frame = (ev) => `data: ${JSON.stringify(ev)}\n\n`;
const started = (runId) => frame({ type: "RUN_STARTED", runId });
const text = (delta) => frame({ type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta });
const FINISHED = frame({ type: "RUN_FINISHED" });
const REPLAY_END = ": replay-end\n\n";

// One SSE response the test feeds by hand.
function stream() {
  let ctrl;
  const enc = new TextEncoder();
  const body = new ReadableStream({ start(c) { ctrl = c; } });
  return {
    response: () => new Response(body, { status: 200 }),
    send: (...chunks) => { for (const c of chunks) ctrl.enqueue(enc.encode(c)); },
    end: () => ctrl.close(),
    drop: () => ctrl.error(new TypeError("network error")),
  };
}

const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

describe("Chat.vue — runs outlive the connection", () => {
  let net, wrapper;

  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // posts/attaches: streams handed out in order. run: what a lookup finds.
    net = { posts: [], attaches: [], run: null, down: false, stops: [], files: {}, calls: [], writes: [], sent: [] };
    vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
      const path = String(url);
      net.calls.push(path);
      if (net.down) throw new TypeError("Failed to fetch");
      if (path === "/agui") {
        net.sent.push({ ...JSON.parse(init.body), savedBefore: net.writes.at(-1)?.record });
        return net.posts.shift().response();
      }
      if (path === "/api/files" && init.method === "POST") {
        const { path: file, contentBase64 } = JSON.parse(init.body);
        const record = JSON.parse(atob(contentBase64));
        if (!file.endsWith("index.json")) net.writes.push({ file, record });
        return json({});
      }
      if (/^\/api\/chat-runs\/[^/]+\/stream$/.test(path)) return net.attaches.shift().response();
      if (path === "/api/chat-runs/stop") { net.stops.push(JSON.parse(init.body)); return json({ stopped: 1 }); }
      if (path.startsWith("/api/chat-runs?")) return json({ run: net.run });
      if (path.startsWith("/api/files/download") || path.startsWith("/api/files?") || path.startsWith("/api/files/")) {
        for (const [id, rec] of Object.entries(net.files)) {
          if (decodeURIComponent(path).includes(`${id}.json`) && (init.method ?? "GET") === "GET") {
            return json({ contentBase64: btoa(JSON.stringify(rec)) });
          }
        }
      }
      return json({});
    }));
  });

  afterEach(() => {
    wrapper?.unmount();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function open(url = "/chat") {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/chat", component: Chat }, { path: "/", component: { template: "<div/>" } }],
    });
    await router.push(url);
    wrapper = mount(Chat, { global: { plugins: [router] } });
    await settle();
    return router;
  }
  const settle = async () => { for (let i = 0; i < 6; i++) await flushPromises(); };
  const running = () => wrapper.findComponent(ChatMessages).props("running");
  async function ask(prompt) {
    wrapper.findComponent(Composer).vm.$emit("update:modelValue", prompt);
    await flushPromises();
    wrapper.findComponent(Composer).vm.$emit("submit");
    await settle();
  }
  const answers = () => useChatStore().currentBuffer().messages.filter((m) => m.role === "assistant");

  it("a broken connection picks the run up again without doubling the text", async () => {
    const first = stream(), second = stream();
    net.posts.push(first);
    net.attaches.push(second);
    await open();
    await ask("hello");
    first.send(started("r1"), text("one "));
    await settle();
    net.run = { runId: "r1", status: "running", prompt: "hello" };
    first.drop();
    await settle();
    second.send(started("r1"), text("one two "), REPLAY_END, text("three"));
    await settle();
    expect(running()).toBe(true);
    second.send(FINISHED);
    await settle();
    expect(answers().map((m) => m.text)).toEqual(["one two three"]);
    expect(running()).toBe(false);
    expect(wrapper.text()).not.toContain("Connection lost");
  });

  it("a replay shows nothing until it is complete", async () => {
    const first = stream(), second = stream();
    net.posts.push(first);
    net.attaches.push(second);
    await open();
    await ask("hello");
    first.send(started("r1"), text("one two"));
    await settle();
    net.run = { runId: "r1", status: "running", prompt: "hello" };
    first.drop();
    await settle();
    second.send(started("r1"), text("one"));
    await settle();
    expect(answers()[0].text).toBe("one two");
  });

  it("a run that is gone ends in an error; Send again repeats the message", async () => {
    const first = stream(), again = stream();
    net.posts.push(first, again);
    await open();
    await ask("hello");
    first.send(started("r1"), text("part"));
    await settle();
    first.drop();
    await settle();
    expect(running()).toBe(false);
    expect(wrapper.text()).toContain("Connection lost");
    expect(wrapper.text()).toContain("part");
    const retry = wrapper.find("[data-testid='msg-retry']");
    expect(retry.text()).toContain("Send again");
    await retry.trigger("click");
    await settle();
    again.send(started("r2"), text("whole"), FINISHED);
    await settle();
    expect(answers().map((m) => m.text)).toEqual(["whole"]);
  });

  it("an earlier finished run is not taken for the answer to a message that never arrived", async () => {
    const first = stream(), second = stream();
    net.posts.push(first, second);
    await open();
    await ask("continue");
    first.send(started("r1"), text("old answer"), FINISHED);
    await settle();
    await ask("continue");
    net.run = { runId: "r1", status: "finished", prompt: "continue" };
    second.drop();
    await settle();
    expect(running()).toBe(false);
    expect(wrapper.text()).toContain("Connection lost");
    expect(net.attaches).toEqual([]);
    expect(answers().map((m) => m.text)).toEqual(["old answer", ""]);
  });

  it("a silent connection counts as lost; pings keep a quiet one alive", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    const tick = async (ms) => { await vi.advanceTimersByTimeAsync(ms); };
    const first = stream();
    net.posts.push(first);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/chat", component: Chat }] });
    await router.push("/chat");
    wrapper = mount(Chat, { global: { plugins: [router] } });
    await tick(10);
    wrapper.findComponent(Composer).vm.$emit("update:modelValue", "hello");
    await tick(1);
    wrapper.findComponent(Composer).vm.$emit("submit");
    await tick(10);
    first.send(started("r1"));
    for (let i = 0; i < 8; i++) { first.send(": ping\n\n"); await tick(15_000); }
    expect(running()).toBe(true);
    await tick(60_000);
    expect(running()).toBe(false);
    expect(wrapper.text()).toContain("Connection lost");
  });

  it("an unreachable server: reconnecting is shown, then an error with Reconnect that works", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    const tick = async (ms) => { await vi.advanceTimersByTimeAsync(ms); };
    const first = stream(), second = stream();
    net.posts.push(first);
    net.attaches.push(second);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/chat", component: Chat }] });
    await router.push("/chat");
    wrapper = mount(Chat, { global: { plugins: [router] } });
    await tick(10);
    wrapper.findComponent(Composer).vm.$emit("update:modelValue", "hello");
    await tick(1);
    wrapper.findComponent(Composer).vm.$emit("submit");
    await tick(10);
    first.send(started("r1"));
    await tick(10);
    net.down = true;
    first.drop();
    await tick(500);
    expect(wrapper.find("[data-testid='chat-reconnecting']").exists()).toBe(true);
    expect(running()).toBe(true);
    await tick(90_000);
    expect(running()).toBe(false);
    const retry = wrapper.find("[data-testid='msg-retry']");
    expect(retry.text()).toContain("Reconnect");
    net.down = false;
    net.run = { runId: "r1", status: "running", prompt: "hello" };
    await retry.trigger("click");
    await tick(10);
    second.send(started("r1"), REPLAY_END, text("done"), FINISHED);
    await tick(10);
    expect(answers().map((m) => [m.text, m.error])).toEqual([["done", null]]);
  });

  const saved = (messages) => ({ id: "s1", title: "t", thread_id: "th1", messages });

  it("a reload picks up the answer that was being written", async () => {
    net.files.s1 = saved([{ role: "user", text: "hello", open: true }]);
    net.run = { runId: "r1", status: "running", prompt: "hello" };
    const s = stream();
    net.attaches.push(s);
    await open("/chat?session=s1");
    expect(running()).toBe(true);
    s.send(started("r1"), text("so far "), REPLAY_END, text("and on"), FINISHED);
    await settle();
    expect(answers().map((m) => m.text)).toEqual(["so far and on"]);
    expect(running()).toBe(false);
    expect(useChatStore().currentBuffer().messages[0].open).toBeUndefined();
  });

  it("a reload that beat the saving of the message brings the message back too", async () => {
    net.files.s1 = saved([{ role: "user", text: "first" }, { role: "assistant", text: "a1", tools: [], runId: "r1" }]);
    net.run = { runId: "r2", status: "running", prompt: "second" };
    const s = stream();
    net.attaches.push(s);
    await open("/chat?session=s1");
    s.send(started("r2"), text("a2"), REPLAY_END, FINISHED);
    await settle();
    expect(useChatStore().currentBuffer().messages.map((m) => m.text)).toEqual(["first", "a1", "second", "a2"]);
  });

  it("a chat whose answer is already saved is left alone", async () => {
    net.files.s1 = saved([{ role: "user", text: "hello" }, { role: "assistant", text: "a1", tools: [], runId: "r1" }]);
    net.run = { runId: "r1", status: "finished", prompt: "hello" };
    await open("/chat?session=s1");
    expect(running()).toBe(false);
    expect(answers().map((m) => m.text)).toEqual(["a1"]);
  });

  it("a reload after the run was lost says so instead of showing nothing", async () => {
    net.files.s1 = saved([{ role: "user", text: "hello", open: true }]);
    await open("/chat?session=s1");
    expect(running()).toBe(false);
    expect(wrapper.text()).toContain("Connection lost");
  });

  it("Stop asks the server to end the run", async () => {
    const first = stream();
    net.posts.push(first);
    await open();
    await ask("hello");
    first.send(started("r1"), text("part"));
    await settle();
    wrapper.findComponent(Composer).vm.$emit("stop");
    await settle();
    expect(net.stops).toEqual([{ threadId: useChatStore().currentBuffer().threadId, runId: "r1" }]);
    expect(running()).toBe(false);
    expect(wrapper.find("[data-testid='msg-stopped']").exists()).toBe(true);
    expect(wrapper.text()).not.toContain("Connection lost");
  });

  it("opening another chat leaves the run going and the new chat idle", async () => {
    const first = stream();
    net.posts.push(first);
    net.files.s2 = { id: "s2", title: "t", thread_id: "th2", messages: [{ role: "user", text: "x" }, { role: "assistant", text: "y", tools: [] }] };
    const router = await open();
    await ask("hello");
    first.send(started("r1"), text("part"));
    await settle();
    await router.push("/chat?session=s2");
    await settle();
    expect(running()).toBe(false);
    expect(net.stops).toEqual([]);
    expect(answers().map((m) => m.text)).toEqual(["y"]);
  });

  // ── The server files the answer as well (agent-gateway/src/agui/answer.ts) ──

  it("a message is in the session file, under the turn id it is sent with, before it is sent", async () => {
    net.posts.push(stream(), stream());
    await open();
    await ask("first");
    const [first] = net.sent;
    expect(first.turnId).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.savedBefore.id).toBe(first.session_id);
    expect(first.savedBefore.messages.at(-1)).toMatchObject({ role: "user", text: "first", open: first.turnId });

    wrapper.findComponent(Composer).vm.$emit("stop");
    await settle();
    await ask("second");
    const second = net.sent[1];
    expect(second.turnId).not.toBe(first.turnId);
    expect(second.savedBefore.messages.at(-1)).toMatchObject({ text: "second", open: second.turnId });
    expect(second.savedBefore.messages[0].open).toBeUndefined();
  });

  it("builds the same answer from a run's events as the server does", async () => {
    const fixture = JSON.parse(readFileSync("../../agent-gateway/test/fixtures/chat-answer.json", "utf8"));
    const s = stream();
    net.posts.push(s);
    await open();
    await ask("hello");
    s.send(...fixture.events.map(frame));
    await settle();
    expect(net.writes.at(-1).record.messages).toEqual([{ role: "user", text: "hello" }, ...fixture.messages]);
  });

  it("a page that comes back after the run is forgotten takes the answer the server filed", async () => {
    const first = stream();
    net.posts.push(first);
    await open();
    await ask("hello");
    first.send(started("r1"), text("par"));
    await settle();
    const { session_id: id } = net.sent[0];
    const filed = [{ role: "user", text: "hello" }, { role: "assistant", text: "partial no more", tools: [], error: null, runId: "r1" }];
    net.files[id] = { id, messages: filed };
    const writes = net.writes.length;
    first.drop();
    await settle();
    expect(running()).toBe(false);
    expect(useChatStore().currentBuffer().messages).toEqual(filed);
    expect(wrapper.text()).not.toContain("Connection lost");
    expect(net.writes.length).toBe(writes);
  });

  it("losing the server never writes over the session, which may have the answer by then", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    const tick = async (ms) => { await vi.advanceTimersByTimeAsync(ms); };
    const first = stream();
    net.posts.push(first);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/chat", component: Chat }] });
    await router.push("/chat");
    wrapper = mount(Chat, { global: { plugins: [router] } });
    await tick(10);
    wrapper.findComponent(Composer).vm.$emit("update:modelValue", "hello");
    await tick(1);
    wrapper.findComponent(Composer).vm.$emit("submit");
    await tick(10);
    first.send(started("r1"));
    await tick(10);
    const uploads = () => fetch.mock.calls.filter(([url, init]) => url === "/api/files" && init?.method === "POST").length;
    const before = uploads();
    net.down = true;
    first.drop();
    await tick(90_000);
    expect(wrapper.find("[data-testid='msg-retry']").text()).toContain("Reconnect");
    expect(uploads()).toBe(before);

    // Reconnect, long after: the run is forgotten, the answer is in the session.
    net.down = false;
    const id = net.sent[0].session_id;
    net.files[id] = { id, messages: [{ role: "user", text: "hello" }, { role: "assistant", text: "filed", tools: [], error: null }] };
    await wrapper.find("[data-testid='msg-retry']").trigger("click");
    await tick(10);
    expect(answers().map((m) => [m.text, m.error])).toEqual([["filed", null]]);
  });

  it("a run of another turn is not taken for this one, even with the same words", async () => {
    net.files.s1 = saved([{ role: "user", text: "continue", open: "turn-2" }]);
    net.run = { runId: "r1", status: "finished", prompt: "continue", turnId: "turn-1" };
    await open("/chat?session=s1");
    expect(net.attaches).toEqual([]);
    expect(wrapper.text()).toContain("Connection lost");
  });
});
