// POST /admin/rate-limits — a limit left out must never become 0 (deny-all).
//
// Registers the real registerAdminRoutes against a fake north client.
import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { generateKeyPair, SignJWT } from "jose";

import { registerAdminRoutes } from "../src/routes/admin.js";
import { BrokerClients } from "../src/broker/clients.js";
import { NorthClient } from "../src/broker/north.js";
import type { SetRateLimitPolicyRequest, SetRateLimitPolicyResponse } from "../gen/ts/proto/broker.js";

const VERIFY_OPTS = { issuer: "http://localhost:18080/realms/aikonos", audience: "aikonos-broker" };

async function post(payload: object) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const token = await new SignJWT({ email: "admin@example.com", tenant_id: "11111111-1111-1111-1111-111111111111" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("admin@example.com")
    .setIssuer(VERIFY_OPTS.issuer)
    .setAudience(VERIFY_OPTS.audience)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

  const sent: SetRateLimitPolicyRequest[] = [];
  const clients: BrokerClients = Object.create(BrokerClients.prototype);
  clients.north = Object.assign(Object.create(NorthClient.prototype) as NorthClient, {
    async setRateLimitPolicy(req: SetRateLimitPolicyRequest): Promise<SetRateLimitPolicyResponse> {
      sent.push(req);
      return { id: "p1" };
    },
  });
  const app = Fastify({ logger: false });
  registerAdminRoutes(app, { clients, jwksResolver: () => Promise.resolve(publicKey), verifyOpts: VERIFY_OPTS });
  const res = await app.inject({ method: "POST", url: "/admin/rate-limits", headers: { authorization: `Bearer ${token}` }, payload });
  await app.close();
  return { status: res.statusCode, sent };
}

test("a blank limit is sent as unlimited, not deny-all", async () => {
  const { status, sent } = await post({ agentId: "", provider: "", rpmLimit: 60 });
  assert.equal(status, 200);
  assert.deepEqual([sent[0].rpmLimit, sent[0].tpmLimit], [60, -1]);
});

test("an explicit 0 still means deny-all", async () => {
  const { sent } = await post({ provider: "openrouter", tpmLimit: 0 });
  assert.deepEqual([sent[0].rpmLimit, sent[0].tpmLimit], [-1, 0]);
});

test("a policy with no limit at all is refused", async () => {
  const { status, sent } = await post({ provider: "openrouter" });
  assert.equal(status, 400);
  assert.equal(sent.length, 0);
});
