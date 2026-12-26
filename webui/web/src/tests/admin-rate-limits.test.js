// Tests for views/admin/RateLimits.vue
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";

vi.mock("../api/admin.js", () => ({
  listRateLimitPolicies: vi.fn(),
  setRateLimitPolicy: vi.fn(),
  deleteRateLimitPolicy: vi.fn(),
  listAgents: vi.fn(),
  listLlmProviders: vi.fn(),
}));

import RateLimits from "../views/admin/RateLimits.vue";
import * as adminApi from "../api/admin.js";
import { choose, selectOptions } from "./ui.js";

async function mountView() {
  const w = mount(RateLimits);
  await flushPromises();
  return w;
}

describe("RateLimits.vue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adminApi.listRateLimitPolicies.mockResolvedValue({ policies: [] });
    adminApi.setRateLimitPolicy.mockResolvedValue({});
    adminApi.listAgents.mockResolvedValue({ agents: [{ id: "a1", name: "Research" }] });
    adminApi.listLlmProviders.mockResolvedValue({ providers: [{ id: "openai", name: "OpenAI" }] });
  });

  it("offers the tenant's agents and providers by id", async () => {
    const w = await mountView();
    expect(selectOptions(w.find("[data-testid='policy-agent-id']")).map((o) => o.value)).toEqual(["", "a1"]);
    expect(selectOptions(w.find("[data-testid='policy-provider']")).map((o) => o.value)).toEqual(["", "openai"]);
  });

  it("sends the picked ids and a numeric limit, and leaves a blank limit out", async () => {
    const w = await mountView();
    await choose(w.find("[data-testid='policy-agent-id']"), "a1");
    await choose(w.find("[data-testid='policy-provider']"), "openai");
    await w.find("[data-testid='policy-rpm-limit']").setValue("60");
    await w.find("[data-testid='add-policy-btn']").trigger("click");
    await flushPromises();
    expect(adminApi.setRateLimitPolicy).toHaveBeenCalledWith({
      agentId: "a1", provider: "openai", rpmLimit: 60, tpmLimit: undefined,
    });
  });

  it("does not load the choices for a caller who is not an admin", async () => {
    adminApi.listRateLimitPolicies.mockResolvedValue({ forbidden: true });
    const w = await mountView();
    expect(w.find("[data-testid='forbidden']").exists()).toBe(true);
    expect(adminApi.listAgents).not.toHaveBeenCalled();
  });
});
