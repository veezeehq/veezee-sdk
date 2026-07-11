import assert from "node:assert/strict";
import { test } from "node:test";
import { VeezeeClient, VeezeeError } from "../src/client.js";
import type { PersonEnvelope, ProvisionEnvelope } from "../src/types.js";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const PROVISION_ENVELOPE: ProvisionEnvelope = {
  entity: "provision",
  platform: "linkedin",
  canonical_url: null,
  data_as_of: null,
  schema_version: "1",
  common: {
    account_id: "acc_123",
    api_key: "vz_trial_abc",
    plan: "trial",
    credits_granted: 500,
    claim_url: "https://veezee.io/claim/xyz",
    upgrade_url: "https://veezee.io/upgrade?account=acc_123&token=abc",
    instructions: "Store this key.",
  },
  platform_fields: {},
  freshness: null,
  usage: { receipt_id: null, credits_quoted: 0, credits_charged: 0, balance_remaining: 500 },
};

function personEnvelope(): PersonEnvelope {
  return {
    entity: "person",
    platform: "linkedin",
    canonical_url: "https://www.linkedin.com/in/example",
    data_as_of: "2026-07-10T00:00:00Z",
    schema_version: "1",
    common: {
      full_name: "Ada Lovelace",
      first_name: "Ada",
      last_name: "Lovelace",
      headline: "Mathematician",
      location: { name: "London", country_code: "GB" },
      about: null,
      current_position: null,
      experience: null,
      education: null,
      skills: null,
      followers: 100,
      connections: 50,
      is_verified: null,
      image_url: null,
      url: "https://www.linkedin.com/in/example",
    },
    platform_fields: {
      urn: "urn:li:fsd_profile:example",
      public_identifier: "example",
      is_influencer: null,
      is_creator: null,
      is_hiring: null,
      has_premium: null,
      open_to_messages: null,
      pronoun: null,
    },
    freshness: {
      source_retrieved_at: "2026-07-10T00:00:00Z",
      served_at: "2026-07-10T00:00:01Z",
      cache_age_seconds: 1,
      freshness_requested: "recent",
      freshness_served: "recent",
    },
    usage: { receipt_id: "rcpt_1", credits_quoted: 4, credits_charged: 4, balance_remaining: 496 },
  };
}

function problem(code: string, message: string, extra: Record<string, unknown> = {}): unknown {
  return { code, message, doc_url: "https://veezee.io/docs/errors", is_retriable: false, ...extra };
}

test("provision() stores the returned api_key on the client", async () => {
  const client = new VeezeeClient({
    fetch: async () => jsonResponse(200, PROVISION_ENVELOPE),
  });
  assert.equal(client.apiKey, undefined);
  const envelope = await client.provision();
  assert.equal(envelope.common.api_key, "vz_trial_abc");
  assert.equal(client.apiKey, "vz_trial_abc");
});

test("getProfile() sends Bearer auth and an Idempotency-Key header", async () => {
  const seen: { auth?: string; idempotencyKey?: string } = {};
  const client = new VeezeeClient({
    apiKey: "vz_trial_abc",
    fetch: async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      seen.auth = headers.authorization;
      seen.idempotencyKey = headers["idempotency-key"];
      return jsonResponse(200, personEnvelope());
    },
  });
  await client.getProfile({ identifier: "example" });
  assert.equal(seen.auth, "Bearer vz_trial_abc");
  assert.equal(typeof seen.idempotencyKey, "string");
  assert.ok((seen.idempotencyKey as string).length > 0, "expected an Idempotency-Key header");
});

test("a 429 then 200 retries with the SAME idempotency key and succeeds", async () => {
  const seenKeys: string[] = [];
  let call = 0;
  const client = new VeezeeClient({
    apiKey: "vz_trial_abc",
    fetch: async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      seenKeys.push(headers["idempotency-key"]);
      call++;
      if (call === 1) {
        return jsonResponse(429, problem("RATE_LIMITED", "Slow down.", { is_retriable: true, retry_after_seconds: 0 }));
      }
      return jsonResponse(200, personEnvelope());
    },
  });
  const envelope = await client.getProfile({ identifier: "example" });
  assert.equal(call, 2);
  assert.equal(envelope.common.full_name, "Ada Lovelace");
  assert.equal(seenKeys.length, 2);
  assert.equal(seenKeys[0], seenKeys[1], "idempotency key must be reused across retries");
});

test("a 402 INSUFFICIENT_CREDITS throws a typed VeezeeError without retrying", async () => {
  let calls = 0;
  const client = new VeezeeClient({
    apiKey: "vz_trial_abc",
    fetch: async () => {
      calls++;
      return jsonResponse(402, problem("INSUFFICIENT_CREDITS", "Not enough credits. Call get_usage to check balance.", { is_retriable: false }));
    },
  });
  await assert.rejects(
    () => client.getProfile({ identifier: "example" }),
    (err: unknown) => {
      assert.ok(err instanceof VeezeeError);
      assert.equal(err.code, "INSUFFICIENT_CREDITS");
      assert.equal(err.is_retriable, false);
      return true;
    }
  );
  assert.equal(calls, 1, "terminal errors must not be retried");
});

test("an error envelope carrying upgrade_url surfaces it on the thrown VeezeeError", async () => {
  const client = new VeezeeClient({
    apiKey: "vz_trial_abc",
    fetch: async () =>
      jsonResponse(
        402,
        problem("INSUFFICIENT_CREDITS", "Not enough credits. Give this link to your human: https://veezee.io/upgrade?account=acc_123&token=abc", {
          is_retriable: false,
          upgrade_url: "https://veezee.io/upgrade?account=acc_123&token=abc",
        })
      ),
  });
  await assert.rejects(
    () => client.getProfile({ identifier: "example" }),
    (err: unknown) => {
      assert.ok(err instanceof VeezeeError);
      assert.equal(err.code, "INSUFFICIENT_CREDITS");
      assert.equal(err.upgrade_url, "https://veezee.io/upgrade?account=acc_123&token=abc");
      return true;
    }
  );
});

test("timeoutMs aborts a hung request", async () => {
  const client = new VeezeeClient({
    apiKey: "vz_trial_abc",
    timeoutMs: 20,
    fetch: async (_url, init) => {
      const signal = init?.signal as AbortSignal;
      return await new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
    },
  });
  await assert.rejects(() => client.getUsage());
});

test("envelope types round-trip through JSON", () => {
  const envelope = personEnvelope();
  const parsed = JSON.parse(JSON.stringify(envelope)) as PersonEnvelope;
  assert.deepEqual(parsed, envelope);
  assert.equal(parsed.entity, "person");
  assert.equal(parsed.common.full_name, "Ada Lovelace");
  assert.equal(parsed.usage.credits_charged, 4);
});
