// /chat-runs: a run started at POST /agui with `resumable` outlives its
// connection, is picked up again by its owner only, and ends on Stop. Real
// routes, HTTP server, supervisor and approval registry; only the broker, the
// forked child and the model are fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import pino from "pino";
import { generateKeyPair, exportJWK, SignJWT, importJWK } from "jose";
import type { JWK } from "jose";

import { registerAgUiRoutes } from "../src/routes/agui.js";
import { BrokerClients } from "../src/broker/clients.js";
import { SouthClient } from "../src/broker/south.js";
import { ApprovalRegistry } from "../src/agui/hitl.js";
import { ChildSupervisor } from "../src/ipc/supervisor.js";
import type { SpawnChildFn, SupervisorDeps, ProviderCredentialResolver } from "../src/ipc/supervisor.js";
import { makePairedChannel, ParentLink, ChildLink } from "../src/ipc/protocol.js";
import type { EgressProxy, RegisterResult, RegisterOptions } from "../src/llm/egress-proxy.js";
import type { Config } from "../src/config.js";
import type { JwksResolver } from "../src/auth/verify.js";

// ── Auth fixtures (mirrors files-move-dir-route.test.ts / workflow-versions.test.ts) ──

async function makeKey() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  return { privateKey, jwk };
}

async function localResolver(jwk: JWK): Promise<JwksResolver> {
  const key = await importJWK(jwk, "RS256");
  return () => Promise.resolve(key);
}

const VERIFY_OPTS = { issuer: "http://localhost:18080/realms/aikonos", audience: "aikonos-broker" };
const TENANT_ID = "tenant-1";
const USER_SUB = "alice@example.com";

async function mintToken(privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"], sub = USER_SUB) {
  return new SignJWT({ sub, email: sub, tenant_id: TENANT_ID })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(VERIFY_OPTS.issuer)
    .setAudience(VERIFY_OPTS.audience)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
}

function fakeConfig(): Config {
  return {
    openrouterApiKey: "", llmModel: "", brokerNorthAddr: "", brokerSouthAddr: "",
    brokerServerName: "", tlsCert: "", tlsKey: "", tlsCa: "", gatewaySpiffeId: "",
    port: 8080, defaultTenantId: TENANT_ID, oidcIssuer: "", oidcJwksUrl: "", oidcAudience: "",
    oidcSubjectClaim: "sub", oidcTenantClaim: "tenant_id", schedulerEnabled: false,
    schedulerTickMs: 30000, schedulerClaimLimit: 10, schedulerRunTimeoutMs: 180000,
    externalPort: 8090, externalCorsOrigins: [],
    externalRateLimit: 60, threadTtlMs: 1800000, maxChildren: 32, childQueueMs: 0, promptCacheTtl: "1h", childTtlMs: 1800000,
    natsUrl: "nats://nats:4222", auditSubject: "aikonos.audit.>", egressTimeoutMs: 120000, brokerTimeoutMs: 30000, rateLimitBreakerThreshold: 5, workflowReasonMaxTokens: 2048, maxLlmCallsPerRun: 100, approvalTimeoutMs: 900000, memorySemanticRecall: true, memoryEmbedTimeoutMs: 10000, subagentMaxWidth: 3, subagentBranchTimeoutMs: 180000,
  };
}

// ── Fake child pool (same idiom as agui-supervisor.test.ts, trimmed to what
// getOrSpawn/run actually touch for this route's default-agent, non-auto path) ──

function makeFakeSpawn(): SpawnChildFn {
  return () => {
    const [parentSide] = makePairedChannel();
    const link = new ParentLink(parentSide);
    link.onExit = () => {};
    link.kill = () => {};
    return link;
  };
}

function makeFakeProxy(): EgressProxy {
  return {
    register: (_opts: RegisterOptions): RegisterResult => ({
      childToken: "fake-token",
      childBaseUrl: "http://127.0.0.1:9999/fake-token/v1",
    }),
    unregister: () => {},
    resetRunBudget: () => {},
    listen: async () => 9999,
    close: async () => {},
  } as unknown as EgressProxy;
}

function makeFakeDeps(): SupervisorDeps {
  return {
    south: {
      getLlmProviders: async () => ({ providers: [] }),
      getTenantModel: async () => ({ model: "anthropic/claude-sonnet-4.6" }),
      listUserSkills: async () => ({ skills: [] }),
      listUserAgentSkills: async () => ({ bundles: [] }),
      listAccessibleMcpServersForAgent: async () => ({ connections: [] }),
      listMcpServerToolsSouth: async () => ({ tools: [] }),
      getAgentSpec: async () => ({ found: false }),
    },
    cfg: { llmModel: "anthropic/claude-sonnet-4.6", defaultTenantId: TENANT_ID },
  };
}

function makeFakeCredentials(): ProviderCredentialResolver {
  return async () => ({
    upstreamBaseUrl: "https://openrouter.ai/api/v1",
    apiKey: "dummy",
    modelId: "anthropic/claude-sonnet-4.6",
    modelAllowlist: ["anthropic/claude-sonnet-4.6"],
    fallbacks: [],
  });
}

function makeFakeBridge() {
  return {
    gate: async () => ({ allow: true }),
    execute: async () => ({ ok: true, output: "result" }),
    delegate: async () => ({ ok: true }),
    saveWorkflow: async () => ({ ok: true }),
    runWorkflow: async () => ({ ok: true, result: null }),
    listWorkflows: async () => ({ ok: true, items: [] }),
    publishWorkflow: async () => ({ ok: true }),
    proposeWorkflow: async () => ({ ok: true }),
    analyzeImage: async () => ({ ok: true, text: "" }),
    scheduleWorkflow: async () => ({ ok: true }),
    setToken: () => {},
    setApprover: () => {},
  };
}


type OnEvent = (e: Record<string, unknown>) => void;

async function setup() {
  const { privateKey, jwk } = await makeKey();
  const clients: BrokerClients = Object.create(BrokerClients.prototype);
  const south: SouthClient = Object.create(SouthClient.prototype);
  const saved: { grant: string; messages: { role: string; text?: string; error?: string | null; stopped?: boolean }[] }[] = [];
  const hooks = { beforeAgent: async () => {}, blocked: false };
  Object.assign(south, {
    getAgentSpec: async () => ({ found: false }),
    resolveRunAgent: async () => {
      await hooks.beforeAgent();
      return { agentId: "00000000-0000-4000-8000-0000000000de", isDefault: true };
    },
    listUserAgentSkills: async () => ({ bundles: [] }),
    saveChatAnswer: async (req: { tenantId: string; answerGrant: string; messages: Uint8Array }) => {
      saved.push({ grant: req.answerGrant, messages: JSON.parse(Buffer.from(req.messages).toString()) });
      return { saved: true };
    },
  });
  clients.south = south;
  clients.north = {
    // Like the broker: an answer grant only for a session and turn, named by both.
    mintSessionGrant: async (req: { userId: string; sessionId?: string; turnId?: string }) => {
      if (hooks.blocked) throw Object.assign(new Error("user is blocked"), { code: 7, details: "user is blocked" });
      return {
        ownerGrant: "grant-test",
        answerGrant: req.sessionId && req.turnId ? `${req.userId}/${req.sessionId}/${req.turnId}` : "",
      };
    },
    getMyAccess: async (req: { userId: string }) => {
      if (hooks.blocked) throw Object.assign(new Error("user is blocked"), { code: 7, details: "user is blocked" });
      return { tenantAdmin: req.userId === USER_SUB };
    },
  } as unknown as BrokerClients["north"];

  const supervisor = new ChildSupervisor(makeFakeProxy(), makeFakeDeps(), () => makeFakeBridge(), makeFakeSpawn(), makeFakeCredentials());
  // The "model": each run hands its event callback to the test and settles when told.
  const started: { runId: string; emit: OnEvent; finish: () => void }[] = [];
  supervisor.run = ((_h: unknown, opts: { runId: string }, onEvent: OnEvent) =>
    new Promise<void>((resolve) => started.push({ runId: opts.runId, emit: onEvent, finish: resolve }))) as unknown as typeof supervisor.run;

  const app = Fastify({ logger: false });
  registerAgUiRoutes(app, {
    clients, jwksResolver: await localResolver(jwk), verifyOpts: VERIFY_OPTS, approvals: new ApprovalRegistry(),
    supervisor, cfg: fakeConfig(), log: pino({ level: "silent" }),
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("expected a bound TCP address");
  const base = `http://127.0.0.1:${address.port}`;
  const tokens: Record<string, string> = {
    alice: await mintToken(privateKey),
    mallory: await mintToken(privateKey, "mallory@example.com"),
  };
  const call = (path: string, init: RequestInit & { as?: string } = {}) =>
    fetch(base + path, {
      ...init,
      headers: {
        authorization: `Bearer ${tokens[init.as ?? "alice"]}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
  const post = (path: string, body: unknown, extra: RequestInit & { as?: string } = {}) =>
    call(path, { method: "POST", body: JSON.stringify(body), ...extra });
  const lookup = async (as = "alice") =>
    ((await (await call("/chat-runs?threadId=th1", { as })).json()) as { run: { runId: string; status: string; prompt: string } | null }).run;
  const close = async () => {
    app.server.closeAllConnections();
    await app.close();
    supervisor.dispose();
  };
  return { call, post, lookup, close, started, hooks, saved };
}

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(cond(), "condition not reached in time");
}

const texts = (body: string) =>
  [...body.matchAll(/"type":"TEXT_MESSAGE_CONTENT"[^\n]*?"delta":"([^"]*)"/g)].map((m) => m[1]).join("");

test("a resumable run survives its connection and is replayed to its owner", async () => {
  const t = await setup();
  try {
    const page = new AbortController();
    await t.post("/agui", { prompt: "hello", threadId: "th1", resumable: true }, { signal: page.signal });
    await until(() => t.started.length === 1);
    t.started[0].emit({ kind: "text_delta", delta: "one " });
    page.abort();
    await new Promise((r) => setTimeout(r, 50));
    t.started[0].emit({ kind: "text_delta", delta: "two " });

    const run = await t.lookup();
    assert.deepEqual(run, { runId: t.started[0].runId, status: "running", prompt: "hello" });

    const again = await t.call(`/chat-runs/${run!.runId}/stream`);
    assert.equal(again.status, 200);
    t.started[0].emit({ kind: "text_delta", delta: "three" });
    t.started[0].finish();
    const body = await again.text();
    assert.equal(texts(body), "one two three");
    assert.match(body, /"type":"RUN_FINISHED"/);

    // Finished, and still there for a page that reloads just now.
    assert.equal((await t.lookup())?.status, "finished");
    assert.equal(texts(await (await t.call(`/chat-runs/${run!.runId}/stream`)).text()), "one two three");
  } finally {
    await t.close();
  }
});

test("another user, a blocked user and an anonymous caller get nothing", async () => {
  const t = await setup();
  try {
    await t.post("/agui", { prompt: "hello", threadId: "th1", resumable: true });
    await until(() => t.started.length === 1);
    const { runId } = t.started[0];

    assert.equal(await t.lookup("mallory"), null);
    assert.equal((await t.call(`/chat-runs/${runId}/stream`, { as: "mallory" })).status, 404);
    for (const body of [{ runId }, { threadId: "th1" }, {}]) {
      assert.deepEqual(await (await t.post("/chat-runs/stop", body, { as: "mallory" })).json(), { stopped: 0 });
    }
    for (const path of ["/chat-runs?threadId=th1", `/chat-runs/${runId}/stream`]) {
      assert.equal((await t.call(path, { as: "nobody" })).status, 401);
    }
    assert.equal((await t.post("/chat-runs/stop", {}, { as: "nobody" })).status, 401);

    t.hooks.blocked = true;
    assert.equal((await t.call("/chat-runs?threadId=th1")).status, 403);
    assert.equal((await t.call(`/chat-runs/${runId}/stream`)).status, 403);
    t.hooks.blocked = false;
    assert.equal((await t.lookup())?.status, "running");
  } finally {
    await t.close();
  }
});

test("Stop ends the run for every page; a malformed filter stops nothing", async () => {
  const t = await setup();
  try {
    const res = await t.post("/agui", { prompt: "hello", threadId: "th1", resumable: true });
    await until(() => t.started.length === 1);
    assert.equal((await t.post("/chat-runs/stop", { threadId: 7 })).status, 400);
    assert.equal((await t.post("/chat-runs/stop", { threadId: "" })).status, 400);
    assert.equal((await t.lookup())?.status, "running");

    assert.deepEqual(await (await t.post("/chat-runs/stop", { threadId: "th1" })).json(), { stopped: 1 });
    assert.match(await res.text(), /aikonos\.run\.stopped/);
    assert.equal(await t.lookup(), null);
  } finally {
    await t.close();
  }
});

test("a page that reloads while the run is still starting finds it", async () => {
  const t = await setup();
  try {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let entered = false;
    t.hooks.beforeAgent = async () => { entered = true; await gate; };
    const page = new AbortController();
    const gone = t.post("/agui", { prompt: "hello", threadId: "th1", resumable: true }, { signal: page.signal }).catch(() => {});
    await until(() => entered);
    page.abort();
    await gone;

    const run = await t.lookup();
    assert.equal(run?.status, "starting");
    const again = await t.call(`/chat-runs/${run!.runId}/stream`);
    release();
    await until(() => t.started.length === 1);
    t.started[0].emit({ kind: "text_delta", delta: "hi" });
    t.started[0].finish();
    assert.equal(texts(await again.text()), "hi");
  } finally {
    await t.close();
  }
});

test("a run stopped while it is starting never reaches the model", async () => {
  const t = await setup();
  try {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let entered = false;
    t.hooks.beforeAgent = async () => { entered = true; await gate; };
    const res = t.post("/agui", { prompt: "hello", threadId: "th1", resumable: true });
    await until(() => entered);
    assert.deepEqual(await (await t.post("/chat-runs/stop", { threadId: "th1" })).json(), { stopped: 1 });
    release();
    assert.match(await (await res).text(), /aikonos\.run\.stopped/);
    assert.equal(t.started.length, 0);
  } finally {
    await t.close();
  }
});

test("a run that is not resumable is not listed", async () => {
  const t = await setup();
  try {
    await t.post("/agui", { prompt: "hello", threadId: "th1" });
    await until(() => t.started.length === 1);
    assert.equal(await t.lookup(), null);
  } finally {
    await t.close();
  }
});

const SESSION = "11111111-1111-4111-8111-111111111111";
const TURN = "22222222-2222-4222-8222-222222222222";
const TURN_BODY = { prompt: "hello", threadId: "th1", resumable: true, session_id: SESSION, turnId: TURN };

test("an answer finished with no page open is filed, once, under its owner's grant", async () => {
  const t = await setup();
  try {
    const page = new AbortController();
    await t.post("/agui", TURN_BODY, { signal: page.signal });
    await until(() => t.started.length === 1);
    assert.equal((await t.lookup() as { turnId?: string }).turnId, TURN);
    page.abort();
    await new Promise((r) => setTimeout(r, 50));
    t.started[0].emit({ kind: "text_delta", delta: "forty-" });
    t.started[0].emit({ kind: "text_delta", delta: "two" });
    assert.equal(t.saved.length, 0);
    t.started[0].finish();
    await until(() => t.saved.length === 1);
    assert.equal(t.saved[0].grant, `${USER_SUB}/${SESSION}/${TURN}`);
    assert.deepEqual(t.saved[0].messages.map((m) => [m.role, m.text, m.error]), [["assistant", "forty-two", null]]);
  } finally {
    await t.close();
  }
  assert.equal(t.saved.length, 1);
});

test("Stop and a gateway shutdown file what there was", async () => {
  const t = await setup();
  await t.post("/agui", TURN_BODY);
  await until(() => t.started.length === 1);
  t.started[0].emit({ kind: "text_delta", delta: "par" });
  await t.post("/chat-runs/stop", { threadId: "th1" });
  assert.deepEqual([t.saved[0].messages[0].text, t.saved[0].messages[0].stopped], ["par", true]);

  await t.post("/agui", TURN_BODY);
  await until(() => t.started.length === 2);
  t.started[1].emit({ kind: "text_delta", delta: "tial" });
  await t.close();
  assert.equal(t.saved.length, 2);
  assert.equal(t.saved[1].messages[0].text, "tial");
  assert.match(t.saved[1].messages[0].error ?? "", /server restarted/);
});

test("nothing is filed for a run that did not ask for it, or asked with malformed ids", async () => {
  const t = await setup();
  try {
    for (const change of [{ resumable: undefined }, { turnId: undefined }, { turnId: "../x" }, { session_id: "../x" }, { turnId: 7 }]) {
      const n = t.started.length;
      await t.post("/agui", { ...TURN_BODY, ...change });
      await until(() => t.started.length === n + 1);
      t.started[n].emit({ kind: "text_delta", delta: "x" });
      t.started[n].finish();
    }
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(t.saved.length, 0);
  } finally {
    await t.close();
  }
});

test("GET /user/access says whether the caller is an admin, without a 403 for a member", async () => {
  const t = await setup();
  try {
    assert.deepEqual(await (await t.call("/user/access")).json(), { tenantAdmin: true });
    const member = await t.call("/user/access", { as: "mallory" });
    assert.equal(member.status, 200);
    assert.deepEqual(await member.json(), { tenantAdmin: false });
    assert.equal((await t.call("/user/access", { as: "nobody" })).status, 401);
    t.hooks.blocked = true;
    assert.equal((await t.call("/user/access")).status, 403);
  } finally {
    await t.close();
  }
});
