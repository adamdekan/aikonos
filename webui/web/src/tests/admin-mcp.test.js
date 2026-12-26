// Tests for views/admin/Mcp.vue (CP7).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import { useUserStore } from "../store/user.js";

vi.mock("../api/admin.js", () => ({
  listAssignments:      vi.fn(),
  assignRole:           vi.fn(),
  revokeRole:           vi.fn(),
  listNetworkRules:     vi.fn(),
  addNetworkRule:       vi.fn(),
  deleteNetworkRule:    vi.fn(),
  listAdminRuns:        vi.fn(),
  listMcpConnections:   vi.fn(),
  addMcpConnection:     vi.fn(),
  updateMcpConnection:  vi.fn(),
  deleteMcpConnection:  vi.fn(),
  listMcpServerTools:   vi.fn(),
  upsertSkill:          vi.fn(),
}));

import Mcp from "../views/admin/Mcp.vue";
import * as adminApi from "../api/admin.js";
import { useToast } from "../components/ui/useToast.js";
import { choose, selectValue } from "./ui.js";

const SAMPLE_CONN = {
  id: "c1",
  name: "my-server",
  url: "https://mcp.example.com",
  transport: "streamable_http",
  authType: "bearer",
  createdBy: "admin@example.com",
  createdAt: "2024-01-01T00:00:00Z",
};

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/admin/mcp", component: Mcp },
      { path: "/", component: { template: "<div/>" } },
    ],
  });
}

describe("Mcp.vue", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useUserStore().setFromProfile({ email: "admin@example.com", sub: "admin@example.com" });
    vi.clearAllMocks();
    // drain any leftover toasts between tests
    const { toasts } = useToast();
    toasts.value = [];
    // Delete asks first; tests that check the question override this.
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("renders connection list from API response", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();
    expect(w.findAll("[data-testid='conn-row']").length).toBe(1);
    expect(w.text()).toContain("my-server");
    expect(w.text()).toContain("https://mcp.example.com");
    // bearer token value must never leak into the rendered DOM
    expect(w.text()).not.toContain("secret");
    // ui-set: DataTable renders the table
    expect(w.find("table").exists()).toBe(true);
  });

  it("addMcpConnection is called with correct body including bearerToken when auth_type=bearer", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [] });
    adminApi.addMcpConnection.mockResolvedValue({ connection: SAMPLE_CONN });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='conn-name']").setValue("my-server");
    await w.find("[data-testid='conn-url']").setValue("https://mcp.example.com");
    await choose(w.find("[data-testid='conn-transport']"), "streamable_http");
    await choose(w.find("[data-testid='conn-auth-type']"), "bearer");
    await w.find("[data-testid='conn-bearer']").setValue("secret-token");
    await w.find("[data-testid='add-conn-btn']").trigger("click");
    await flushPromises();

    expect(adminApi.addMcpConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "my-server",
        url: "https://mcp.example.com",
        transport: "streamable_http",
        authType: "bearer",
        bearerToken: "secret-token",
      }),
    );
  });

  it("bearer field is hidden when auth_type is none", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [] });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await choose(w.find("[data-testid='conn-auth-type']"), "none");
    expect(w.find("[data-testid='conn-bearer']").exists()).toBe(false);
  });

  it("addMcpConnection is called WITHOUT bearerToken when auth_type is none", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [] });
    adminApi.addMcpConnection.mockResolvedValue({ connection: { ...SAMPLE_CONN, authType: "none" } });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='conn-name']").setValue("no-auth");
    await w.find("[data-testid='conn-url']").setValue("https://mcp.example.com");
    await choose(w.find("[data-testid='conn-auth-type']"), "none");
    await w.find("[data-testid='add-conn-btn']").trigger("click");
    await flushPromises();

    const callArg = adminApi.addMcpConnection.mock.calls[0][0];
    expect(callArg).not.toHaveProperty("bearerToken");
  });

  it("edit pre-fills existing fields from the row", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='edit-c1']").trigger("click");
    await flushPromises();

    expect(w.find("[data-testid='conn-name']").element.value).toBe("my-server");
    expect(w.find("[data-testid='conn-url']").element.value).toBe("https://mcp.example.com");
    expect(selectValue(w.find("[data-testid='conn-transport']"))).toBe("streamable_http");
    expect(selectValue(w.find("[data-testid='conn-auth-type']"))).toBe("bearer");
  });

  it("updateMcpConnection is called with correct id and body on edit submit", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    adminApi.updateMcpConnection.mockResolvedValue({ connection: SAMPLE_CONN });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='edit-c1']").trigger("click");
    await flushPromises();

    await w.find("[data-testid='conn-name']").setValue("renamed");
    await w.find("[data-testid='add-conn-btn']").trigger("click");
    await flushPromises();

    expect(adminApi.updateMcpConnection).toHaveBeenCalledWith(
      "c1",
      expect.objectContaining({ name: "renamed" }),
    );
    // bearer field was left blank on edit — keep-existing-token path must not send a token
    const callArg = adminApi.updateMcpConnection.mock.calls[0][1];
    expect(callArg).not.toHaveProperty("bearerToken");
  });

  it("deleteMcpConnection is called with connection id on delete click", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    adminApi.deleteMcpConnection.mockResolvedValue({ success: true });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await w.find("[data-testid='delete-c1']").trigger("click");
    await flushPromises();
    expect(adminApi.deleteMcpConnection).not.toHaveBeenCalled();
    await w.find("[data-testid='delete-c1']").trigger("click");
    await flushPromises();
    expect(adminApi.deleteMcpConnection).toHaveBeenCalledWith("c1");
    confirmSpy.mockRestore();
  });

  it("disables Add while the connection is being added (slow OAuth discovery)", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [] });
    let finish;
    adminApi.addMcpConnection.mockReturnValue(new Promise((r) => { finish = r; }));
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();
    await w.find("[data-testid='conn-name']").setValue("s");
    await w.find("[data-testid='conn-url']").setValue("https://mcp.example.com");
    await w.find("[data-testid='add-conn-btn']").trigger("click");
    await flushPromises();
    const btn = w.find("[data-testid='add-conn-btn']");
    expect(btn.attributes("disabled")).toBeDefined();
    expect(btn.text()).toContain("Adding");
    finish({ connection: SAMPLE_CONN });
    await flushPromises();
    expect(w.find("[data-testid='add-conn-btn']").attributes("disabled")).toBeUndefined();
  });

  it("renders not-an-admin empty-state on forbidden response without throwing", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ forbidden: true });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();
    expect(w.find("[data-testid='forbidden']").exists()).toBe(true);
    expect(w.find("[data-testid='conn-row']").exists()).toBe(false);
  });

  // --- new: forbidden mutation handling ---

  it("add submit with forbidden response shows error banner, no toast, form NOT cleared", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [] });
    adminApi.addMcpConnection.mockResolvedValue({ forbidden: true, error: "not an admin" });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='conn-name']").setValue("test-srv");
    await w.find("[data-testid='conn-url']").setValue("https://test.com");
    await w.find("[data-testid='add-conn-btn']").trigger("click");
    await flushPromises();

    expect(w.find("[data-testid='error-banner']").exists()).toBe(true);
    expect(w.find("[data-testid='error-banner']").text()).toContain("not an admin");
    // form NOT cleared
    expect(w.find("[data-testid='conn-name']").element.value).toBe("test-srv");
    // load NOT called again
    expect(adminApi.listMcpConnections).toHaveBeenCalledTimes(1);
    // no toast
    const { toasts } = useToast();
    expect(toasts.value.filter(t => t.color === "success").length).toBe(0);
  });

  it("update submit with forbidden response shows error banner, form NOT cleared", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    adminApi.updateMcpConnection.mockResolvedValue({ forbidden: true, error: "not an admin" });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='edit-c1']").trigger("click");
    await flushPromises();
    await w.find("[data-testid='conn-name']").setValue("renamed");
    await w.find("[data-testid='add-conn-btn']").trigger("click");
    await flushPromises();

    expect(w.find("[data-testid='error-banner']").exists()).toBe(true);
    expect(w.find("[data-testid='error-banner']").text()).toContain("not an admin");
    expect(w.find("[data-testid='conn-name']").element.value).toBe("renamed");
  });

  it("delete with forbidden response shows error banner", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    adminApi.deleteMcpConnection.mockResolvedValue({ forbidden: true, error: "not an admin" });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='delete-c1']").trigger("click");
    await flushPromises();

    expect(w.find("[data-testid='error-banner']").exists()).toBe(true);
    expect(w.find("[data-testid='error-banner']").text()).toContain("not an admin");
    expect(adminApi.listMcpConnections).toHaveBeenCalledTimes(1);
  });

  it("submit with empty required fields shows validation error, addMcpConnection NOT called", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [] });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    // name and url both empty
    await w.find("[data-testid='add-conn-btn']").trigger("click");
    await flushPromises();

    expect(w.find("[data-testid='error-banner']").exists()).toBe(true);
    expect(w.find("[data-testid='error-banner']").text().toLowerCase()).toContain("name and url");
    expect(adminApi.addMcpConnection).not.toHaveBeenCalled();
  });

  it("add success fires a toast", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [] });
    adminApi.addMcpConnection.mockResolvedValue({ connection: SAMPLE_CONN });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='conn-name']").setValue("my-server");
    await w.find("[data-testid='conn-url']").setValue("https://mcp.example.com");
    await w.find("[data-testid='add-conn-btn']").trigger("click");
    await flushPromises();

    const { toasts } = useToast();
    expect(toasts.value.some(t => t.color === "success")).toBe(true);
  });

  it("delete success fires a toast", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    adminApi.deleteMcpConnection.mockResolvedValue({ success: true });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='delete-c1']").trigger("click");
    await flushPromises();

    const { toasts } = useToast();
    expect(toasts.value.some(t => t.color === "success")).toBe(true);
  });

  // AG-02: a connector can be granted to one user or a group next to agents.
  it("Access panel grants and revokes permitted_user / permitted_group", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    adminApi.listAssignments.mockResolvedValue({ tuples: [
      { user: "agent:a1", relation: "permitted_agent", object: "mcp_connector:c1" },
      { user: "user:bob@example.com", relation: "permitted_user", object: "mcp_connector:c1" },
      { user: "user:x", relation: "permitted_user", object: "mcp_connector:other" },
    ] });
    adminApi.assignRole.mockResolvedValue({ success: true });
    adminApi.revokeRole.mockResolvedValue({ success: true });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='access-c1']").trigger("click");
    await flushPromises();
    expect(w.findAll("[data-testid='conn-grant-row']").length).toBe(2);

    await w.find("[data-testid='conn-grant-user-input']").setValue("alice@example.com");
    await w.find("[data-testid='conn-grant-user-btn']").trigger("click");
    await flushPromises();
    expect(adminApi.assignRole).toHaveBeenCalledWith({
      user: "user:alice@example.com", relation: "permitted_user", object: "mcp_connector:c1",
    });

    await w.find("[data-testid='conn-grant-group-input']").setValue("ops");
    await w.find("[data-testid='conn-grant-group-btn']").trigger("click");
    await flushPromises();
    expect(adminApi.assignRole).toHaveBeenCalledWith({
      user: "group:ops#member", relation: "permitted_group", object: "mcp_connector:c1",
    });

    await w.find("[data-testid='conn-grant-revoke-user:bob@example.com']").trigger("click");
    await flushPromises();
    expect(adminApi.revokeRole).toHaveBeenCalledWith({
      user: "user:bob@example.com", relation: "permitted_user", object: "mcp_connector:c1",
    });
  });
  it("AG-08: Tools panel lists discovered tools and confirms an effect class", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    adminApi.listMcpServerTools.mockResolvedValue({ tools: [
      { toolId: "mcp:c1:query_rows", name: "query_rows", readOnlyHint: true, effectClass: "destructive", effectClassConfirmed: false },
    ] });
    adminApi.upsertSkill.mockResolvedValue({ skill: {} });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();

    await w.find("[data-testid='tools-c1']").trigger("click");
    await flushPromises();
    expect(adminApi.listMcpServerTools).toHaveBeenCalledWith("c1");
    expect(w.findAll("[data-testid='conn-tool-row']").length).toBe(1);
    expect(w.find("[data-testid='tool-status-query_rows']").text()).toBe("unconfirmed");

    await choose(w.find("[data-testid='tool-class-query_rows']"), "read_only");
    await w.find("[data-testid='tool-confirm-query_rows']").trigger("click");
    await flushPromises();
    expect(adminApi.upsertSkill).toHaveBeenCalledWith("mcp:c1:query_rows", { effectClass: "read_only", enabled: true });
    expect(adminApi.listMcpServerTools).toHaveBeenCalledTimes(2);
  });

  // AG-09: oauth auth type sends the optional client fields; bearer is labelled service mode.
  it("oauth auth type sends client id, scopes and secret; bearer shows as service mode", async () => {
    adminApi.listMcpConnections.mockResolvedValue({ connections: [SAMPLE_CONN] });
    adminApi.addMcpConnection.mockResolvedValue({ connection: { ...SAMPLE_CONN, id: "c2", authType: "oauth" } });
    const router = makeRouter();
    await router.push("/admin/mcp");
    const w = mount(Mcp, { global: { plugins: [router] } });
    await flushPromises();
    expect(w.find("[data-testid='auth-c1']").text()).toBe("service (shared bearer)");

    await w.find("[data-testid='conn-name']").setValue("oauth-server");
    await w.find("[data-testid='conn-url']").setValue("https://mcp.example.com/mcp");
    await choose(w.find("[data-testid='conn-auth-type']"), "oauth");
    expect(w.find("[data-testid='conn-bearer']").exists()).toBe(false);
    await w.find("[data-testid='conn-oauth-client-id']").setValue("pre-registered");
    await w.find("[data-testid='conn-oauth-client-secret']").setValue("s3cret");
    await w.find("[data-testid='conn-oauth-scopes']").setValue("read  write");
    await w.find("[data-testid='add-conn-btn']").trigger("click");
    await flushPromises();
    expect(adminApi.addMcpConnection).toHaveBeenCalledWith(expect.objectContaining({
      authType: "oauth", oauthClientId: "pre-registered", oauthClientSecret: "s3cret", oauthScopes: ["read", "write"],
    }));
    expect(adminApi.addMcpConnection.mock.calls[0][0].bearerToken).toBeUndefined();
  });
});
