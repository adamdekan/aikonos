// Tests for the sidebar-gear UserSettingsModal.
// Modal.vue teleports its content to document.body, so DOM assertions query
// document directly (mirroring ui-modal.test.js's convention) rather than
// wrapper.find, which does not traverse Teleport in this vue-test-utils version.
import { mount, flushPromises } from "@vue/test-utils";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import UserSettingsModal from "../components/UserSettingsModal.vue";
import { useUserStore } from "../store/user.js";
import { useThemeStore } from "../store/theme.js";
import { usePrefsStore } from "../store/prefs.js";
import { choose, selectOptions, selectValue } from "./ui.js";

vi.mock("../auth/oidc.js", () => ({
  logout:         vi.fn().mockResolvedValue(undefined),
  login:          vi.fn(),
  getUser:        vi.fn().mockResolvedValue(null),
  getAccessToken: vi.fn().mockResolvedValue(null),
  handleCallback: vi.fn(),
}));

// AG-01: the Chat pane's default-agent picker talks to the broker via these.
const stopRuns = vi.hoisted(() => vi.fn());
vi.mock("../api/chatRuns.js", () => ({ stopRuns }));

vi.mock("../api/agents.js", () => ({
  listMyAgents:    vi.fn().mockResolvedValue({ agents: [{ id: "a1", name: "Research" }] }),
  getDefaultAgent: vi.fn().mockResolvedValue({ agentId: "" }),
  setDefaultAgent: vi.fn(),
}));

function click(el) {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

function setInputValue(el, value) {
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

let wrapper;

describe("UserSettingsModal.vue", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (wrapper) wrapper.unmount();
    wrapper = null;
  });

  it("renders the four categories and defaults to Account", async () => {
    wrapper = mount(UserSettingsModal, { props: { open: true }, attachTo: document.body });
    await nextTick();
    const railButtons = document.querySelectorAll("[data-testid^='settings-cat-']");
    const labels = Array.from(railButtons).map((b) => b.textContent.trim());
    expect(labels).toEqual(["Account", "Appearance", "Chat", "Memory"]);
    const active = document.querySelector("[data-testid='settings-cat-account']");
    expect(active.getAttribute("aria-current")).toBe("page");
  });

  it("switches panes when a rail button is clicked", async () => {
    wrapper = mount(UserSettingsModal, { props: { open: true }, attachTo: document.body });
    await nextTick();
    click(document.querySelector("[data-testid='settings-cat-appearance']"));
    await wrapper.vm.$nextTick();
    expect(document.querySelector("[data-testid='settings-cat-appearance']").getAttribute("aria-current")).toBe("page");
    expect(document.querySelector("[data-testid='settings-cat-account']").getAttribute("aria-current")).toBeNull();
    expect(document.querySelector("[data-testid='theme-radio-system']")).not.toBeNull();
  });

  it("shows the display name and email on the Account pane", async () => {
    const store = useUserStore();
    store.setFromProfile({ email: "alice@example.com", sub: "sub-alice" });
    wrapper = mount(UserSettingsModal, { props: { open: true }, attachTo: document.body });
    await nextTick();
    expect(document.body.textContent).toContain("Alice");
    expect(document.body.textContent).toContain("alice@example.com");
  });

  it("clicking the theme radio calls setMode", async () => {
    const themeStore = useThemeStore();
    wrapper = mount(UserSettingsModal, { props: { open: true }, attachTo: document.body });
    await nextTick();
    click(document.querySelector("[data-testid='settings-cat-appearance']"));
    await wrapper.vm.$nextTick();
    click(document.querySelector("[data-testid='theme-radio-light']").closest("label"));
    await wrapper.vm.$nextTick();
    expect(themeStore.mode).toBe("light");
  });

  it("chat controls mutate the prefs store", async () => {
    const prefs = usePrefsStore();
    wrapper = mount(UserSettingsModal, { props: { open: true }, attachTo: document.body });
    await nextTick();
    click(document.querySelector("[data-testid='settings-cat-chat']"));
    await wrapper.vm.$nextTick();
    // chat-persist is a switch (role=switch button) — each click flips it.
    click(document.querySelector("[data-testid='chat-persist-checkbox']"));
    await wrapper.vm.$nextTick();
    expect(prefs.chatPersistEnabled).toBe(false);
    expect(document.querySelector("[data-testid='chat-persist-turns']").hasAttribute("disabled")).toBe(true);

    click(document.querySelector("[data-testid='chat-persist-checkbox']"));
    await wrapper.vm.$nextTick();
    setInputValue(document.querySelector("[data-testid='chat-persist-turns']"), 50);
    await wrapper.vm.$nextTick();
    expect(prefs.chatPersistTurns).toBe(50);
  });

  it("agent instructions textarea mutates the prefs store and shows the counter", async () => {
    const prefs = usePrefsStore();
    wrapper = mount(UserSettingsModal, { props: { open: true }, attachTo: document.body });
    await nextTick();
    click(document.querySelector("[data-testid='settings-cat-chat']"));
    await wrapper.vm.$nextTick();

    const textarea = document.querySelector("[data-testid='chat-instructions']");
    expect(textarea).not.toBeNull();
    expect(textarea.getAttribute("maxlength")).toBe("2000");

    textarea.value = "answer in German";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(prefs.chatInstructions).toBe("answer in German");
    expect(document.querySelector("[data-testid='chat-instructions-counter']").textContent)
      .toContain("16 / 2000");
  });

  it("Sign out calls store.clear(), stops the user's runs, then logout()", async () => {
    const { logout } = await import("../auth/oidc.js");
    const store = useUserStore();
    store.setFromProfile({ email: "alice@example.com", sub: "sub-alice" });
    wrapper = mount(UserSettingsModal, { props: { open: true }, attachTo: document.body });
    await nextTick();
    const callOrder = [];
    const clearSpy = vi.spyOn(store, "clear").mockImplementation(() => callOrder.push("clear"));
    // A failed stop must not hold up the sign-out.
    stopRuns.mockImplementation(() => {
      callOrder.push("stop runs");
      return Promise.reject(new Error("gateway unreachable"));
    });
    logout.mockImplementation(() => {
      callOrder.push("logout");
      return Promise.resolve();
    });
    click(document.querySelector("[data-testid='settings-signout-btn']"));
    await vi.waitFor(() => expect(callOrder).toContain("logout"));
    expect(callOrder).toEqual(["clear", "stop runs", "logout"]);
    clearSpy.mockRestore();
  });

  it("emits close when Close is clicked", async () => {
    wrapper = mount(UserSettingsModal, { props: { open: true }, attachTo: document.body });
    await nextTick();
    click(document.querySelector("[data-testid='settings-close-btn']"));
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted("close")).toBeTruthy();
  });

  it("Default agent picker offers usable agents and saves the choice; a refusal reverts it", async () => {
    const api = await import("../api/agents.js");
    api.setDefaultAgent.mockResolvedValueOnce({ agentId: "a1" });
    wrapper = mount(UserSettingsModal, { props: { open: true }, attachTo: document.body });
    await nextTick();
    click(document.querySelector("[data-testid='settings-cat-chat']"));
    await flushPromises();
    expect(selectOptions("default-agent-select").map((o) => o.value)).toEqual(["", "a1"]);
    expect(selectValue("default-agent-select")).toBe("");

    await choose("default-agent-select", "a1");
    await flushPromises();
    expect(api.setDefaultAgent).toHaveBeenCalledWith("a1");
    expect(selectValue("default-agent-select")).toBe("a1");

    api.setDefaultAgent.mockResolvedValueOnce({ forbidden: true, error: "no access" });
    await choose("default-agent-select", "");
    await flushPromises();
    expect(selectValue("default-agent-select")).toBe("a1");
  });
});
