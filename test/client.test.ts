import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SDK_VERSION, VeezeeClient, VeezeeError } from "../src/client.js";
import type { PersonEnvelope, UsageEnvelope } from "../src/types.js";

// The client now resolves an ambient key (VEEZEE_API_KEY / ~/.veezee/config)
// on first use, so these tests must run keyless-by-construction or a real
// key on the test machine leaks into every "no Authorization header" assert.
process.env.VEEZEE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "veezee-client-test-"));
delete process.env.VEEZEE_API_KEY;

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function personEnvelope(): PersonEnvelope {
  return {
    entity: "person",
    platform: "linkedin",
    canonical_url: "https://www.linkedin.com/in/example",
    data_as_of: "2026-07-12T00:00:00Z",
    schema_version: "2",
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
      source_retrieved_at: "2026-07-12T00:00:00Z",
      served_at: "2026-07-12T00:00:01Z",
      cache_age_seconds: 1,
      served_from_cache: true,
      freshness_requested: "recent",
      freshness_served: "recent",
    },
    usage: { receipt_id: "rcpt_1", credits_quoted: 4, credits_charged: 4, balance_remaining: 496 },
  };
}

function usageEnvelope(): UsageEnvelope {
  return {
    entity: "usage",
    platform: "linkedin",
    canonical_url: null,
    data_as_of: null,
    schema_version: "2",
    common: {
      plan: "trial",
      platforms: ["linkedin"],
      balance_remaining: 500,
      realtime_ops_used: 0,
      realtime_ops_limit: 10,
      concurrent_limit: 1,
      recent_receipts: [],
      claim_url: null,
      upgrade_url: "https://veezee.io/upgrade?account=acc_123&token=abc",
      manage_url: "https://veezee.io/manage?account=acc_123&token=abc",
    },
    platform_fields: {},
    freshness: null,
    usage: { receipt_id: null, credits_quoted: 0, credits_charged: 0, balance_remaining: 500 },
  };
}

function problem(code: string, message: string, extra: Record<string, unknown> = {}): unknown {
  return { code, message, doc_url: "https://veezee.io/docs/errors", is_retriable: false, ...extra };
}

test("new VeezeeClient() with no apiKey sends no Authorization header (the server answers KEY_REQUIRED; transport just omits the header)", async () => {
  const seen: { auth?: string } = {};
  const client = new VeezeeClient({
    fetch: async (_url, init) => {
      seen.auth = (init?.headers as Record<string, string>).authorization;
      return jsonResponse(200, personEnvelope());
    },
  });
  assert.equal(client.apiKey, undefined);
  const envelope = await client.linkedin.getProfile({ identifier: "example" });
  assert.equal(seen.auth, undefined);
  assert.equal(envelope.common.full_name, "Ada Lovelace");
});

test("client.linkedin.getProfile() hits GET /v1/linkedin/profiles, sends Bearer auth and an Idempotency-Key header", async () => {
  const seen: { path?: string; auth?: string; idempotencyKey?: string } = {};
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
    fetch: async (url, init) => {
      seen.path = new URL(String(url)).pathname;
      const headers = init?.headers as Record<string, string>;
      seen.auth = headers.authorization;
      seen.idempotencyKey = headers["idempotency-key"];
      return jsonResponse(200, personEnvelope());
    },
  });
  await client.linkedin.getProfile({ identifier: "example" });
  assert.equal(seen.path, "/v1/linkedin/profiles");
  assert.equal(seen.auth, "Bearer vz_live_abc");
  assert.equal(typeof seen.idempotencyKey, "string");
  assert.ok((seen.idempotencyKey as string).length > 0, "expected an Idempotency-Key header");
});

test("client.linkedin.searchPeople() hits GET /v1/linkedin/search", async () => {
  const seen: { path?: string } = {};
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
    fetch: async (url) => {
      seen.path = new URL(String(url)).pathname;
      return jsonResponse(200, {
        entity: "people_search",
        platform: "linkedin",
        canonical_url: null,
        data_as_of: null,
        schema_version: "2",
        common: { results: [], returned_count: 0, total_matches: 0, cursor: null, next_url: null, truncation_hint: null },
        platform_fields: {},
        freshness: null,
        usage: { receipt_id: "rcpt_3", credits_quoted: 10, credits_charged: 10, balance_remaining: 482 },
      });
    },
  });
  await client.linkedin.searchPeople({ keywords: "CTO" });
  assert.equal(seen.path, "/v1/linkedin/search");
});

test("client.linkedin.getCompany() hits GET /v1/linkedin/companies with the same query/headers pattern", async () => {
  const seen: { path?: string; query?: string; auth?: string } = {};
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
    fetch: async (url, init) => {
      const u = new URL(String(url));
      seen.path = u.pathname;
      seen.query = u.search;
      seen.auth = (init?.headers as Record<string, string>).authorization;
      return jsonResponse(200, {
        entity: "company",
        platform: "linkedin",
        canonical_url: null,
        data_as_of: null,
        schema_version: "2",
        common: { name: "Acme", description: null, website_url: null, industry: [], employee_count: null, employee_count_range: null, followers: null, founded_year: null, specialities: [], headquarters: null, logo_url: null, url: "https://www.linkedin.com/company/acme" },
        platform_fields: {},
        freshness: null,
        usage: { receipt_id: "rcpt_2", credits_quoted: 4, credits_charged: 4, balance_remaining: 492 },
      });
    },
  });
  await client.linkedin.getCompany({ identifier: "acme" });
  assert.equal(seen.path, "/v1/linkedin/companies");
  assert.equal(seen.query, "?identifier=acme");
  assert.equal(seen.auth, "Bearer vz_live_abc");
});

test("client.linkedin.getPosts() hits GET /v1/linkedin/posts", async () => {
  const seen: { path?: string } = {};
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
    fetch: async (url) => {
      seen.path = new URL(String(url)).pathname;
      return jsonResponse(200, {
        entity: "posts",
        platform: "linkedin",
        canonical_url: null,
        data_as_of: null,
        schema_version: "2",
        common: { results: [], cursor: null, next_url: null, returned_count: 0, author_type: "company" },
        platform_fields: {},
        freshness: null,
        usage: { receipt_id: "rcpt_4", credits_quoted: 4, credits_charged: 4, balance_remaining: 488 },
      });
    },
  });
  await client.linkedin.getPosts({ identifier: "acme" });
  assert.equal(seen.path, "/v1/linkedin/posts");
});

test("client.linkedin methods stay bound when destructured", async () => {
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
    fetch: async () => jsonResponse(200, personEnvelope()),
  });
  const { getProfile } = client.linkedin;
  const envelope = await getProfile({ identifier: "example" });
  assert.equal(envelope.common.full_name, "Ada Lovelace");
});

test("client.resolveUrl() hits GET /v1/linkedin/resolve-url and surfaces usage.free_tier_hint from the envelope", async () => {
  const seen: { path?: string; auth?: string } = {};
  const client = new VeezeeClient({
    fetch: async (url, init) => {
      seen.path = new URL(String(url)).pathname;
      seen.auth = (init?.headers as Record<string, string>).authorization;
      return jsonResponse(200, {
        entity: "url_resolution",
        platform: "linkedin",
        canonical_url: null,
        data_as_of: null,
        schema_version: "2",
        common: { input_url: "https://www.linkedin.com/in/example", type: "person", id: "urn:li:fsd_profile:example", handle: "example", canonical_url: "https://www.linkedin.com/in/example" },
        platform_fields: {},
        freshness: null,
        usage: { receipt_id: "rcpt_5", credits_quoted: 2, credits_charged: 2, balance_remaining: null, free_tier_hint: "Drew from the per-IP daily free tier. Paying upgrades this same key: https://veezee.io/upgrade" },
      });
    },
  });
  const envelope = await client.resolveUrl({ url: "https://www.linkedin.com/in/example" });
  assert.equal(seen.path, "/v1/linkedin/resolve-url");
  assert.equal(seen.auth, undefined);
  assert.equal(envelope.common.type, "person");
  assert.equal(envelope.usage.free_tier_hint, "Drew from the per-IP daily free tier. Paying upgrades this same key: https://veezee.io/upgrade");
});

test("client.getUsage() hits GET /v1/usage and surfaces platforms + manage_url", async () => {
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
    fetch: async () => jsonResponse(200, usageEnvelope()),
  });
  const envelope = await client.getUsage();
  assert.equal(envelope.common.plan, "trial");
  assert.deepEqual(envelope.common.platforms, ["linkedin"]);
  assert.equal(envelope.common.manage_url, "https://veezee.io/manage?account=acc_123&token=abc");
});

test("an un-keyed getUsage() call throws KEY_REQUIRED carrying mint_url (run `vz init` to fix)", async () => {
  const client = new VeezeeClient({
    fetch: async () =>
      jsonResponse(
        401,
        problem("KEY_REQUIRED", "This call needs a key. Run `vz init` to mint a free one.", {
          mint_url: "https://api.veezee.io/v1/keys/mint",
        })
      ),
  });
  await assert.rejects(
    () => client.getUsage(),
    (err: unknown) => {
      assert.ok(err instanceof VeezeeError);
      assert.equal(err.code, "KEY_REQUIRED");
      assert.equal(err.mint_url, "https://api.veezee.io/v1/keys/mint");
      return true;
    }
  );
});

test("client.checkout() works without a key: POST /v1/checkout with no Authorization header", async () => {
  const seen: { path?: string; method?: string; auth?: string; body?: unknown } = {};
  const client = new VeezeeClient({
    fetch: async (url, init) => {
      seen.path = new URL(String(url)).pathname;
      seen.method = init?.method;
      seen.auth = (init?.headers as Record<string, string>).authorization;
      seen.body = init?.body ? JSON.parse(String(init.body)) : undefined;
      return jsonResponse(200, { checkout_url: "https://checkout.stripe.com/pay/abc" });
    },
  });
  const result = await client.checkout({ pack: "flex" });
  assert.equal(seen.path, "/v1/checkout");
  assert.equal(seen.method, "POST");
  assert.equal(seen.auth, undefined);
  assert.deepEqual(seen.body, { pack: "flex" });
  assert.equal(result.checkout_url, "https://checkout.stripe.com/pay/abc");
});

test("a 429 then 200 retries with the SAME idempotency key and succeeds", async () => {
  const seenKeys: string[] = [];
  let call = 0;
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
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
  const envelope = await client.linkedin.getProfile({ identifier: "example" });
  assert.equal(call, 2);
  assert.equal(envelope.common.full_name, "Ada Lovelace");
  assert.equal(seenKeys.length, 2);
  assert.equal(seenKeys[0], seenKeys[1], "idempotency key must be reused across retries");
});

test("a 402 INSUFFICIENT_CREDITS throws a typed VeezeeError without retrying", async () => {
  let calls = 0;
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
    fetch: async () => {
      calls++;
      return jsonResponse(402, problem("INSUFFICIENT_CREDITS", "Not enough credits. Call get_usage to check balance.", { is_retriable: false }));
    },
  });
  await assert.rejects(
    () => client.linkedin.getProfile({ identifier: "example" }),
    (err: unknown) => {
      assert.ok(err instanceof VeezeeError);
      assert.equal(err.code, "INSUFFICIENT_CREDITS");
      assert.equal(err.is_retriable, false);
      return true;
    }
  );
  assert.equal(calls, 1, "terminal errors must not be retried");
});

test("a 403 NOT_ENTITLED throws a typed VeezeeError", async () => {
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
    fetch: async () => jsonResponse(403, problem("NOT_ENTITLED", "This key is not entitled to call this platform.", { is_retriable: false })),
  });
  await assert.rejects(
    () => client.linkedin.getProfile({ identifier: "example" }),
    (err: unknown) => {
      assert.ok(err instanceof VeezeeError);
      assert.equal(err.code, "NOT_ENTITLED");
      return true;
    }
  );
});

test("an error envelope carrying upgrade_url surfaces it on the thrown VeezeeError", async () => {
  const client = new VeezeeClient({
    fetch: async () =>
      jsonResponse(
        402,
        problem("INSUFFICIENT_CREDITS", "Not enough credits. Give this link to your human: https://veezee.io/upgrade", {
          is_retriable: false,
          upgrade_url: "https://veezee.io/upgrade",
        })
      ),
  });
  await assert.rejects(
    () => client.linkedin.getProfile({ identifier: "example" }),
    (err: unknown) => {
      assert.ok(err instanceof VeezeeError);
      assert.equal(err.code, "INSUFFICIENT_CREDITS");
      assert.equal(err.upgrade_url, "https://veezee.io/upgrade");
      return true;
    }
  );
});

test("an error envelope carrying an offer surfaces it intact on the thrown VeezeeError", async () => {
  const offer = {
    offer_version: 1,
    reason: "INSUFFICIENT_CREDITS",
    currency: "usd",
    packs: [{ pack: "flex", mode: "payment", price_usd_cents: 2000, credits: 10000 }],
    rails: ["stripe_checkout"],
    checkout_url: "https://veezee.io/upgrade",
    resume: "After payment, retry the same call with the same Idempotency-Key. The failed attempt charged nothing.",
    refund_policy: "Failed or unfulfilled calls are refunded to the credit balance automatically.",
  };
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
    fetch: async () =>
      jsonResponse(402, problem("INSUFFICIENT_CREDITS", "Not enough credits.", { is_retriable: false, credits_required: 8, offer })),
  });
  await assert.rejects(
    () => client.linkedin.getProfile({ identifier: "example" }),
    (err: unknown) => {
      assert.ok(err instanceof VeezeeError);
      assert.equal(err.credits_required, 8);
      assert.deepEqual(err.offer, offer);
      assert.deepEqual(err.toShape().offer, offer);
      return true;
    }
  );
});

test("timeoutMs aborts a hung request", async () => {
  const client = new VeezeeClient({
    apiKey: "vz_live_abc",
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
  assert.equal(parsed.schema_version, "2");
  assert.equal(parsed.common.full_name, "Ada Lovelace");
  assert.equal(parsed.usage.credits_charged, 4);
});

test("requests carry User-Agent veezee-sdk/<version> by default; an override (the CLI) wins", async () => {
  const seen: string[] = [];
  const fetchStub: typeof globalThis.fetch = async (_url, init) => {
    seen.push((init?.headers as Record<string, string>)["user-agent"]);
    return jsonResponse(200, personEnvelope());
  };
  await new VeezeeClient({ fetch: fetchStub }).linkedin.getProfile({ identifier: "example" });
  await new VeezeeClient({ fetch: fetchStub, userAgent: `veezee-cli/${SDK_VERSION}` }).linkedin.getProfile({ identifier: "example" });
  assert.equal(seen[0], `veezee-sdk/${SDK_VERSION}`);
  assert.equal(seen[1], `veezee-cli/${SDK_VERSION}`);
});

test("SDK_VERSION matches package.json version", async () => {
  const pkg = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(SDK_VERSION, pkg.version);
});

test("quickstart truth: with VEEZEE_API_KEY set, new VeezeeClient() sends the key without mint()", async () => {
  process.env.VEEZEE_API_KEY = "vz_trial_ambient";
  try {
    const seen: { auth?: string } = {};
    const client = new VeezeeClient({
      fetch: async (_url, init) => {
        seen.auth = (init?.headers as Record<string, string>).authorization;
        return jsonResponse(200, usageEnvelope());
      },
    });
    await client.getUsage();
    assert.equal(seen.auth, "Bearer vz_trial_ambient");
  } finally {
    delete process.env.VEEZEE_API_KEY;
  }
});
