// POST /agui history[] validation. Mirrors agui-user-instructions.test.ts's fixtures: a malformed
// or oversized history must be a 400 BEFORE the SSE hijack and before any
// child is forked — the same caps the external :8090 surface already enforces
// (src/history-validation.ts, shared by both).
import { test } from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import Fastify from "fastify";
import pino from "pino";
import { generateKeyPair, exportJWK, SignJWT, importJWK } from "jose";
import type { JWK } from "jose";

import { recentHistory, validateHistory } from "../src/history-validation.js";
import { registerAgUiRoutes } from "../src/routes/agui.js";
import { BrokerClients } from "../src/broker/clients.js";
import { SouthClient } from "../src/broker/south.js";
import { ApprovalRegistry } from "../src/agui/hitl.js";
import { ChildSupervisor } from "../src/ipc/supervisor.js";
import type { SpawnChildFn, SupervisorDeps, ProviderCredentialResolver } from "../src/ipc/supervisor.js";
import type { EgressProxy, RegisterResult, RegisterOptions } from "../src/llm/egress-proxy.js";
import type { Config } from "../src/config.js";
import type { JwksResolver } from "../src/auth/verify.js";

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

async function mintToken(privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"]) {
  return new SignJWT({ sub: USER_SUB, email: USER_SUB, tenant_id: TENANT_ID })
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

function makeCountingSpawn(): { spawnFn: SpawnChildFn; count: number[] } {
  const count = [0];
  const spawnFn: SpawnChildFn = () => {
    count[0]++;
    throw new Error("must not be reached — validation must reject before any spawn");
  };
  return { spawnFn, count };
}

const dummyCredentials: ProviderCredentialResolver = async () => {
  throw new Error("must not be reached — validation must reject before credential resolution");
};

function postAgui(port: number, token: string, body: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: "/agui",
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        let buf = "";
        res.on("data", (d: Buffer) => { buf += d.toString(); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: buf }));
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

test("POST /agui: malformed history is a 400 before any child spawn", async () => {
  const { privateKey, jwk } = await makeKey();
  const jwksResolver = await localResolver(jwk);
  const token = await mintToken(privateKey);

  const clients: BrokerClients = Object.create(BrokerClients.prototype);
  const south: SouthClient = Object.create(SouthClient.prototype);
  Object.assign(south, {
    getAgentSpec: async () => ({ found: false }),
    resolveRunAgent: async () => ({ agentId: "00000000-0000-4000-8000-0000000000de", isDefault: true }), // AG-01 tenant default agent
    listUserAgentSkills: async () => ({ bundles: [] }),
  });
  clients.south = south;
  // F171: /agui mints the session grant its south reads present.
  clients.north = { mintSessionGrant: async () => ({ ownerGrant: "grant-test" }) } as unknown as BrokerClients["north"];

  const { spawnFn, count: spawnCount } = makeCountingSpawn();
  const supervisor = new ChildSupervisor(
    makeFakeProxy(),
    makeFakeDeps(),
    () => ({
      gate: async () => ({ allow: true }),
      execute: async () => ({ ok: true, output: null }),
      delegate: async () => ({ ok: true }),
      saveWorkflow: async () => ({ ok: true }),
      runWorkflow: async () => ({ ok: true, result: null }),
      listWorkflows: async () => ({ ok: true, items: [] }),
      publishWorkflow: async () => ({ ok: true }),
      proposeWorkflow: async () => ({ ok: true }),
      analyzeImage: async () => ({ ok: true, text: "" }),
      scheduleWorkflow: async () => ({ ok: true }),
    }),
    spawnFn,
    dummyCredentials,
  );

  const app = Fastify({ logger: false });
  try {
    registerAgUiRoutes(app, {
      clients,
      jwksResolver,
      verifyOpts: VERIFY_OPTS,
      approvals: new ApprovalRegistry(),
      supervisor,
      cfg: fakeConfig(),
      log: pino({ level: "silent" }),
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a bound TCP address");
    }

    const notAnArray = await postAgui(address.port, token, {
      prompt: "hello", threadId: "t1", runId: "r1", history: "not-an-array",
    });
    assert.equal(notAnArray.status, 400, "non-array history must be a clean 400");

    const badRole = await postAgui(address.port, token, {
      prompt: "hello", threadId: "t2", runId: "r2",
      history: [{ role: "system", content: "x" }],
    });
    assert.equal(badRole.status, 400, "an invalid role must be a clean 400");

    const badRoleInLongChat = await postAgui(address.port, token, {
      prompt: "hello", threadId: "t3", runId: "r3",
      history: [{ role: "system", content: "x" }, ...Array.from({ length: 101 }, () => ({ role: "user", content: "x" }))],
    });
    assert.equal(badRoleInLongChat.status, 400, "trimming must not hide a malformed entry");

    assert.equal(spawnCount[0], 0, "no child may be forked for a request rejected by history validation");
  } finally {
    app.server.closeAllConnections();
    await app.close();
    supervisor.dispose();
  }
});

// The chat clients send the whole conversation. A long one used to be refused
// for good; now its oldest turns are left out and the caps still hold.
test("recentHistory: keeps the newest turns that fit, starting with a user turn", () => {
  const chat = (n: number, content: string) =>
    Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `${i}${content}` }));
  for (const long of [chat(103, "x"), chat(60, "x".repeat(5000)), chat(400, "\u00e9".repeat(900))]) {
    const res = validateHistory(recentHistory(long));
    assert.ok(res.ok, "the trimmed history passes the caps");
    assert.equal(res.history[0]?.role, "user");
    assert.deepEqual(res.history.at(-1), long.at(-1), "the newest turn is kept");
    assert.ok(res.history.length > 30);
  }
  const short = chat(100, "x");
  assert.equal(recentHistory(short), short, "a history within the caps is untouched");
  assert.deepEqual(recentHistory([{ role: "user", content: "x".repeat(201 * 1024) }]), []);
});

// H-05 / AG-01: /agui with an agent the user lacks can_use on is refused (403)
// before any child is forked. The broker decides (ResolveRunAgent); the route
// passes the requested id through and maps PERMISSION_DENIED to 403.
test("POST /agui: an agent the user may not use is a 403 before any child spawn", async () => {
  const { privateKey, jwk } = await makeKey();
  const jwksResolver = await localResolver(jwk);
  const token = await mintToken(privateKey);

  const forbidden = "11111111-0000-4000-8000-000000000001";
  const asked: string[] = [];
  const clients: BrokerClients = Object.create(BrokerClients.prototype);
  const south: SouthClient = Object.create(SouthClient.prototype);
  Object.assign(south, {
    listUserAgentSkills: async () => ({ bundles: [] }),
    resolveRunAgent: async (req: { agentId: string }) => {
      asked.push(req.agentId);
      throw Object.assign(new Error("PermissionDenied"), { code: 7, details: `you do not have access to agent ${req.agentId}` });
    },
  });
  clients.south = south;
  // F171: /agui mints the session grant its south reads present.
  clients.north = { mintSessionGrant: async () => ({ ownerGrant: "grant-test" }) } as unknown as BrokerClients["north"];

  const { spawnFn, count: spawnCount } = makeCountingSpawn();
  const supervisor = new ChildSupervisor(makeFakeProxy(), makeFakeDeps(), () => {
    throw new Error("must not be reached");
  }, spawnFn, dummyCredentials);

  const app = Fastify({ logger: false });
  try {
    registerAgUiRoutes(app, {
      clients, jwksResolver, verifyOpts: VERIFY_OPTS, approvals: new ApprovalRegistry(),
      supervisor, cfg: fakeConfig(), log: pino({ level: "silent" }),
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a bound TCP address");
    }
    const res = await postAgui(address.port, token, { prompt: "hello", threadId: "t1", runId: "r1", agentId: forbidden });
    assert.equal(res.status, 403, "an agent without can_use must be a 403");
    assert.deepEqual(asked, [forbidden], "the requested agent id reaches the broker check verbatim");
    assert.equal(spawnCount[0], 0, "no child may be forked for a refused agent");
  } finally {
    app.server.closeAllConnections();
    await app.close();
    supervisor.dispose();
  }
});
