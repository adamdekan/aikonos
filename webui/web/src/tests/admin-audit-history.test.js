// Tests for views/admin/AuditHistory.vue
// api/client.js is mocked so no server is needed.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import { useUserStore } from "../store/user.js";

vi.mock("../api/client.js", () => ({
  get:      vi.fn(),
  post:     vi.fn(),
  del:      vi.fn(),
  patch:    vi.fn(),
  download: vi.fn(),
}));

import AuditHistory from "../views/admin/AuditHistory.vue";
import * as client from "../api/client.js";
import { choose } from "./ui.js";

const SAMPLE_EVENT = {
  event_id: "evt-001",
  event_type: "aikonos.broker.tool.invoked",
  actor_user_id: "alice@example.com",
  resource_ref: "aikonos:tool:web.fetch",
  decision: 1,
  occurred_at: { seconds: 1700000000, nanos: 0 },
};

const SAMPLE_EVENT_2 = {
  event_id: "evt-002",
  event_type: "aikonos.broker.plan.denied",
  actor_user_id: "bob@example.com",
  resource_ref: "aikonos:task:t2",
  decision: 2,
  occurred_at: { seconds: 1700000001, nanos: 0 },
};

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/admin/audit/history", component: AuditHistory },
      { path: "/", component: { template: "<div/>" } },
    ],
  });
}

describe("AuditHistory.vue", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useUserStore().setFromProfile({ email: "admin@example.com", sub: "admin@example.com" });
    vi.clearAllMocks();
  });
  afterEach(() => vi.restoreAllMocks());

  // ── Case 1: search form + rows + load more ─────────────────────────────────
  it("submitting the search form calls client.get with entered filters; rows render", async () => {
    client.get.mockResolvedValue({ events: [SAMPLE_EVENT], nextCursor: "", storeConfigured: true });
    const router = makeRouter();
    await router.push("/admin/audit/history");
    const w = mount(AuditHistory, { global: { plugins: [router] } });

    // Fill form fields
    await w.find("[data-testid='filter-actor']").setValue("alice@example.com");
    await w.find("[data-testid='filter-event-type']").setValue("aikonos.broker.tool.invoked");
    await choose(w.find("[data-testid='filter-decision']"), "1");
    await w.find("[data-testid='search-btn']").trigger("click");
    await flushPromises();

    expect(client.get).toHaveBeenCalledWith(
      expect.stringContaining("/admin/audit/query"),
    );
    const url = client.get.mock.calls[0][0];
    expect(url).toContain("actor=alice%40example.com");
    expect(url).toContain("event_type=aikonos.broker.tool.invoked");
    expect(url).toContain("decision=1");

    expect(w.findAll("[data-testid='audit-history-row']").length).toBe(1);
    expect(w.text()).toContain("aikonos.broker.tool.invoked");
    expect(w.text()).toContain("alice@example.com");
    // ui-set: DataTable renders the table
    expect(w.find("table").exists()).toBe(true);
  });

  it("'Load more' button is shown when nextCursor is set; clicking it appends next page", async () => {
    client.get
      .mockResolvedValueOnce({ events: [SAMPLE_EVENT], nextCursor: "cursor-abc", storeConfigured: true })
      .mockResolvedValueOnce({ events: [SAMPLE_EVENT_2], nextCursor: "", storeConfigured: true });

    const router = makeRouter();
    await router.push("/admin/audit/history");
    const w = mount(AuditHistory, { global: { plugins: [router] } });

    await w.find("[data-testid='search-btn']").trigger("click");
    await flushPromises();

    // First page: 1 row + Load more visible
    expect(w.findAll("[data-testid='audit-history-row']").length).toBe(1);
    const loadMore = w.find("[data-testid='load-more-btn']");
    expect(loadMore.exists()).toBe(true);

    await loadMore.trigger("click");
    await flushPromises();

    // Second call must include the cursor
    const secondUrl = client.get.mock.calls[1][0];
    expect(secondUrl).toContain("cursor=cursor-abc");

    // Both rows now rendered
    expect(w.findAll("[data-testid='audit-history-row']").length).toBe(2);

    // No more Load more
    expect(w.find("[data-testid='load-more-btn']").exists()).toBe(false);
  });

  it("'Load more' is absent when nextCursor is empty", async () => {
    client.get.mockResolvedValue({ events: [SAMPLE_EVENT], nextCursor: "", storeConfigured: true });
    const router = makeRouter();
    await router.push("/admin/audit/history");
    const w = mount(AuditHistory, { global: { plugins: [router] } });

    await w.find("[data-testid='search-btn']").trigger("click");
    await flushPromises();

    expect(w.find("[data-testid='load-more-btn']").exists()).toBe(false);
  });

  // ── Case 2: verify integrity ───────────────────────────────────────────────
  it("Verify integrity: ok:true shows intact banner", async () => {
    client.get.mockResolvedValue({
      total: 42, ok: true, signed: true, storeConfigured: true,
      headEventId: "head-001", tailEventId: "tail-042",
      breaks: [], signatureFailures: [],
    });
    const router = makeRouter();
    await router.push("/admin/audit/history");
    const w = mount(AuditHistory, { global: { plugins: [router] } });

    await w.find("[data-testid='verify-btn']").trigger("click");
    await flushPromises();

    expect(client.get).toHaveBeenCalledWith(
      expect.stringContaining("/admin/audit/verify"),
    );
    expect(w.find("[data-testid='verify-result']").exists()).toBe(true);
    expect(w.find("[data-testid='verify-result']").text()).toContain("intact");
  });

  it("Verify integrity: breaks + signature failures shows count and offending ids", async () => {
    client.get.mockResolvedValue({
      total: 10, ok: false, signed: true, storeConfigured: true,
      headEventId: "head-001", tailEventId: "tail-010",
      breaks: [{ eventId: "evt-005", detail: "hash mismatch" }],
      signatureFailures: [{ eventId: "evt-007", detail: "bad sig" }],
    });
    const router = makeRouter();
    await router.push("/admin/audit/history");
    const w = mount(AuditHistory, { global: { plugins: [router] } });

    await w.find("[data-testid='verify-btn']").trigger("click");
    await flushPromises();

    const result = w.find("[data-testid='verify-result']");
    expect(result.exists()).toBe(true);
    const txt = result.text();
    expect(txt).toContain("1");        // 1 break
    expect(txt).toContain("evt-005");  // offending id
    expect(txt).toContain("evt-007");  // sig failure id
  });

  it("Verify integrity: truncated or skipped renders incomplete, never intact", async () => {
    client.get.mockResolvedValue({
      total: 5000, ok: false, verdict: "incomplete", truncated: true, skipped: 2,
      signed: true, storeConfigured: true, headEventId: "h", tailEventId: "t",
      breaks: [], signatureFailures: [],
    });
    const router = makeRouter();
    await router.push("/admin/audit/history");
    const w = mount(AuditHistory, { global: { plugins: [router] } });

    await w.find("[data-testid='verify-btn']").trigger("click");
    await flushPromises();

    const result = w.find("[data-testid='verify-result']");
    expect(result.classes()).toContain("fail");
    expect(result.text()).toContain("incomplete");
    expect(result.text()).toContain("2 unreadable");
    expect(result.text()).not.toContain("intact");
  });

  // ── Case 3: forbidden ──────────────────────────────────────────────────────
  it("forbidden:true response shows admin empty-state without throwing", async () => {
    client.get.mockResolvedValue({ forbidden: true });
    const router = makeRouter();
    await router.push("/admin/audit/history");
    const w = mount(AuditHistory, { global: { plugins: [router] } });

    await w.find("[data-testid='search-btn']").trigger("click");
    await flushPromises();

    expect(w.find("[data-testid='forbidden']").exists()).toBe(true);
    expect(w.find("[data-testid='audit-history-row']").exists()).toBe(false);
  });

  it("forbidden:true on verify shows admin empty-state without throwing", async () => {
    client.get.mockResolvedValue({ forbidden: true });
    const router = makeRouter();
    await router.push("/admin/audit/history");
    const w = mount(AuditHistory, { global: { plugins: [router] } });

    await w.find("[data-testid='verify-btn']").trigger("click");
    await flushPromises();

    expect(w.find("[data-testid='forbidden']").exists()).toBe(true);
  });

  it("long actor and resource cells ellipsize and keep the full value in a title", async () => {
    const w = await mountWith([SAMPLE_EVENT]);
    const cells = w.find("[data-testid='audit-history-row']").findAll("td");
    expect(cells[2].find(".truncate").text()).toBe("alice@example.com");
    expect(cells[2].find(".truncate").attributes("title")).toBe("alice@example.com");
    expect(cells[3].find(".truncate").text()).toBe("aikonos:tool:web.fetch");
    expect(cells[3].find(".truncate").attributes("title")).toBe("aikonos:tool:web.fetch");
  });

  // ── Case 4: decision evidence ──────────────────────────────────────────────
  const DECISION_EVENT = {
    event_id: "0199a4f0-3c2e-7d41-9b6a-1f2e3d4c5b6a",
    event_type: "aikonos.broker.policy.decision",
    actor_user_id: "alice@example.com",
    resource_ref: "aikonos:task:t1#1",
    decision: 3,
    occurred_at: { seconds: 1700000002, nanos: 0 },
  };

  async function mountWith(events) {
    client.get.mockResolvedValue({ events, nextCursor: "", storeConfigured: true });
    const router = makeRouter();
    await router.push("/admin/audit/history");
    const w = mount(AuditHistory, { global: { plugins: [router] } });
    await w.find("[data-testid='search-btn']").trigger("click");
    await flushPromises();
    await w.find("[data-testid='audit-history-row']").trigger("click");
    await flushPromises();
    return w;
  }

  it("a decision record offers its evidence as a download, saved unchanged", async () => {
    const doc = '{"kind":"aikonos.decision-evidence/v1"}';
    client.download.mockResolvedValue({ text: doc });
    const created = [];
    globalThis.URL.createObjectURL = vi.fn((blob) => { created.push(blob); return "blob:evidence"; });
    globalThis.URL.revokeObjectURL = vi.fn();

    const w = await mountWith([DECISION_EVENT]);
    expect(w.find("[data-testid='evidence-panel']").exists()).toBe(true);
    await w.find("[data-testid='evidence-btn']").trigger("click");
    await flushPromises();

    expect(client.download).toHaveBeenCalledWith(`/admin/audit/evidence/${DECISION_EVENT.event_id}`);
    expect(created).toHaveLength(1);
    const saved = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsText(created[0]);
    });
    expect(saved).toBe(doc);
    expect(w.find("[data-testid='evidence-error']").exists()).toBe(false);
  });

  it("other events have no evidence panel", async () => {
    const w = await mountWith([SAMPLE_EVENT]);
    expect(w.find("[data-testid='evidence-panel']").exists()).toBe(false);
  });

  it("a non-admin is told evidence export needs a tenant admin", async () => {
    client.download.mockResolvedValue({ forbidden: true });
    const w = await mountWith([DECISION_EVENT]);
    await w.find("[data-testid='evidence-btn']").trigger("click");
    await flushPromises();
    expect(w.find("[data-testid='evidence-error']").text()).toContain("tenant admin");
  });
});
