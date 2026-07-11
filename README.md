# @veezee/sdk

Typed REST client and CLI for the [Veezee API](https://veezee.io): LinkedIn data for AI agents (profiles, people search, companies, posts), metered in credits with per-call receipts. Zero runtime dependencies, built on Node 20's global `fetch`.

## Install

```
npm install @veezee/sdk
```

Node 20+ required.

## Quickstart

No signup, no card: `provision()` gets you a free trial key (500 credits).

```ts
import { VeezeeClient } from "@veezee/sdk";

const client = new VeezeeClient();
const { common } = await client.provision();
console.log("key:", common.api_key); // shown once, store it

const profile = await client.getProfile({ identifier: "williamhgates" });
console.log(profile.common.full_name, profile.common.headline);
```

Already have a key? Pass it in directly and skip `provision()`:

```ts
const client = new VeezeeClient({ apiKey: process.env.VEEZEE_API_KEY });
```

## Auth

Every method after `provision()` sends `Authorization: Bearer <apiKey>`. `provision()` and `claim()` need no key. Calling `provision()` stores the new key on the client instance, so subsequent calls on the same client work immediately.

## The seven methods

```ts
await client.provision();
// -> ProvisionEnvelope { common: { api_key, credits_granted, claim_url, ... } }

await client.resolveUrl({ url: "https://www.linkedin.com/in/williamhgates" });
// -> UrlResolutionEnvelope { common: { type: "person", id, handle, canonical_url } }

await client.getProfile({ identifier: "williamhgates", sections: ["experience", "education"] });
// -> PersonEnvelope { common: { full_name, headline, experience, ... } }

await client.searchPeople({ keywords: "CTO", current_company: "anthropic", limit: 20 });
// -> PeopleSearchEnvelope { common: { results, cursor, total_matches } }

await client.getCompany({ identifier: "microsoft" });
// -> CompanyEnvelope { common: { name, industry, employee_count, ... } }

await client.getPosts({ identifier: "microsoft" });
// -> PostsEnvelope { common: { results, cursor, author_type } }

await client.getUsage();
// -> UsageEnvelope { common: { plan, balance_remaining, recent_receipts } }
```

`checkout({ pack: "flex" | "production" })` and `claim({ token, email? })` are also available for the billing/claim flow (see `veezee.io/pricing` and a `provision()` response's `claim_url`).

Every response is an **envelope**: `{ entity, platform, canonical_url, data_as_of, schema_version, common, platform_fields, freshness, usage }`. `usage.credits_charged` and `usage.receipt_id` are on every call; `freshness` tells you how old the data is.

## Error handling

Non-2xx responses throw a typed `VeezeeError` (extends `Error`) carrying the API's problem+json body:

```ts
import { VeezeeError } from "@veezee/sdk";

try {
  await client.getProfile({ identifier: "someone" });
} catch (err) {
  if (err instanceof VeezeeError) {
    console.error(err.code, err.message); // message is a next-turn instruction
    if (err.is_retriable) {
      // safe to retry as-is; the client already retried transient errors internally
    }
  }
}
```

The client retries `RATE_LIMITED`, `CONCURRENCY_LIMIT`, `UPSTREAM_UNAVAILABLE`, `INTERNAL`, and network/timeout failures up to 3 attempts with exponential backoff, honoring `retry_after_seconds` when present. Every metered call gets one `Idempotency-Key` (UUID), reused across its own retries: retries never double-charge. Terminal errors (bad input, insufficient credits, auth) throw immediately without retrying.

## CLI

The package ships a `veezee` bin (noun-verb, mirrors the methods above):

```
veezee provision
veezee resolve <url>
veezee profile get <identifier> [--sections a,b] [--realtime]
veezee people search [--keywords x] [--title x] [--company x] [--limit n]
veezee company get <identifier>
veezee posts get <identifier>
veezee usage
```

Add `--json` on any command for machine-readable output (the raw envelope). Auth via `--key <apiKey>` or the `VEEZEE_API_KEY` env var. `--base-url` overrides the API host. Exit codes: `0` success, `1` failure, `2` usage error, `4` auth required. Run `veezee --help` (or no args) for examples.

## Agent skills

The package ships an installable agent skill at `skills/prospect-enrich/SKILL.md` (batch prospect enrichment with budget rules). After `npm install @veezee/sdk`, add it to your agent with the [skills CLI](https://skills.sh) local-path syntax:

```
npx skills add ./node_modules/@veezee/sdk/skills
```

The same pack (plus future ones) also installs straight from GitHub: `npx skills add veezeehq/veezee-skills`.

## Development

```
npm install
npm run build   # tsc -> dist/
npm test        # compiles test/ and runs node --test
npm pack --dry-run
```

CI should run exactly this sequence (`npm ci && npm run build && npm test`) on Node 20+; this package has no separate lint step and no network calls in its test suite.

## Docs

Full API reference: https://veezee.io/docs

## About this repository

This is the source mirror of `@veezee/sdk`, synced from our development monorepo at each release. Issues and discussions are welcome here; the npm package is the canonical artifact.
