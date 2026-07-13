# @veezee/sdk

Typed REST client and CLI for the [Veezee API](https://veezee.io): LinkedIn, Reddit, and X (formerly Twitter) data for AI agents, metered in credits with per-call receipts. Zero runtime dependencies, built on Node 20's global `fetch`. Current version: 0.3.1.

## Install

```
npm install @veezee/sdk
```

Node 20+ required.

## Quickstart

No signup, no card, no key: every data call works with no `Authorization` header at all, under a small free per-IP daily budget.

```ts
import { VeezeeClient } from "@veezee/sdk";

const client = new VeezeeClient();
const profile = await client.linkedin.getProfile({ identifier: "williamhgates" });
console.log(profile.common.full_name, profile.common.headline);
```

That is the whole starting point: `new VeezeeClient()` with no arguments. When you outgrow the keyless budget, calls throw a payment-fixable `VeezeeError` carrying `upgrade_url` (buy a key at [veezee.io/upgrade](https://veezee.io/upgrade), no login required). Pass the new key in and keep going:

```ts
const client = new VeezeeClient({ apiKey: process.env.VEEZEE_API_KEY });
```

## Auth

Every call sends `Authorization: Bearer <apiKey>` when `apiKey` is set, and no `Authorization` header at all otherwise (keyless). `get_usage` is the one exception: it always needs a key, since a keyless caller has no account to report on.

## The API surface

Platform tools live under `client.linkedin`, `client.reddit`, and `client.x`; account/billing tools (platform-independent) are top-level:

```ts
await client.linkedin.getProfile({ identifier: "williamhgates", sections: ["experience", "education"] });
// -> PersonEnvelope { common: { full_name, headline, experience, ... } }

await client.linkedin.searchPeople({ keywords: "CTO", current_company: "anthropic", limit: 20 });
// -> PeopleSearchEnvelope { common: { results, cursor, total_matches } }

await client.linkedin.getCompany({ identifier: "microsoft" });
// -> CompanyEnvelope { common: { name, industry, employee_count, ... } }

await client.linkedin.getPosts({ identifier: "microsoft" });
// -> PostsEnvelope { common: { results, cursor, author_type } }

await client.reddit.search({ query: "notion alternative", type: "comments" });
// -> RedditSearchEnvelope { common: { type: "comments", comments, cursor, returned_count } }

await client.reddit.getSubredditPosts({ subreddit_name: "selfhosted", sort: "new" });
// -> RedditPostsEnvelope { common: { results, cursor, returned_count } }

await client.x.getProfile({ identifier: "nasa" });
// -> XProfileEnvelope { common: { screen_name, name, followers, description, ... } }

await client.x.search({ query: "veezee api", type: "recent" });
// -> XSearchEnvelope { common: { type: "recent", tweets, cursor, returned_count } }

await client.resolveUrl({ url: "https://www.linkedin.com/in/williamhgates" });
// -> UrlResolutionEnvelope { common: { type: "person", id, handle, canonical_url } }
// client.reddit.resolveUrl and client.x.resolveUrl work the same way for their own URLs.

await client.getUsage();
// -> UsageEnvelope { common: { plan, platforms, balance_remaining, recent_receipts, upgrade_url, manage_url } }

await client.checkout({ pack: "flex" | "production" });
// -> { checkout_url } — works keyless too: paying mints a fresh account and its key
```

Every response is an **envelope**: `{ entity, platform, canonical_url, data_as_of, schema_version, common, platform_fields, freshness, usage }`. `usage.credits_charged` and `usage.receipt_id` are on every call; `freshness` tells you how old the data is. Keyless responses also carry `usage.keyless_hint`, explaining what budget the call drew from.

## Error handling

Non-2xx responses throw a typed `VeezeeError` (extends `Error`) carrying the API's problem+json body:

```ts
import { VeezeeError } from "@veezee/sdk";

try {
  await client.linkedin.getProfile({ identifier: "someone" });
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

Errors a payment can fix also carry `upgrade_url` (give it to your human), `credits_required` (on `INSUFFICIENT_CREDITS`: the credits the call needed), and `offer` (typed `OfferV1`): pack prices, `checkout_url` (the same link as `upgrade_url`), and `resume`, which says exactly how to retry after payment.

## CLI

The package ships a `veezee` bin, with `vz` as a short alias for the same binary (noun-verb, mirrors the methods above):

```
veezee linkedin profile get <identifier> [--sections a,b] [--realtime]
veezee linkedin search [--keywords x] [--title x] [--company x] [--limit n]
veezee linkedin company get <identifier>
veezee linkedin posts get <identifier>
veezee reddit search <query> [--type posts|comments|subreddits|users] [--sort x] [--range x]
veezee reddit subreddit-posts <name> [--sort x] [--range x]
veezee reddit user <username> [--sections comments,posts,subreddits]
veezee reddit post <id1,id2,...> [--detail concise|full] [--comment-id x]
veezee x search <query> [--type recent|popular|people]
veezee x profile <identifier> [--by screen_name|id]
veezee x tweets <identifier> [--mode posts|posts_and_replies|highlights] [--no-retweets]
veezee resolve-url <url>
veezee usage
```

For example, `vz reddit search "notion alternative" --type comments` or `vz x profile nasa`. Every platform namespace also has its own `resolve-url`: `vz reddit resolve-url <url>`, `vz x resolve-url <url>`.

Add `--json` on any command for machine-readable output (the raw envelope). Auth via `--key <apiKey>` or the `VEEZEE_API_KEY` env var; omit both for keyless calls. `--base-url` overrides the API host. Exit codes: `0` success, `1` failure, `2` usage error, `4` auth required. Run `vz --help` (or no args) for examples.

## Agent skills

The package ships six installable SKILL.md packs under `skills/`: prospect-enrich, candidate-sourcing, company-enrichment, account-research, post-voice-research, and reddit-monitoring. After `npm install @veezee/sdk`, add them to your agent with the [skills CLI](https://skills.sh) local-path syntax:

```
npx skills add ./node_modules/@veezee/sdk/skills
```

The same packs also install straight from GitHub ([veezeehq/veezee-skills](https://github.com/veezeehq/veezee-skills)): `npx skills add veezeehq/veezee-skills`. Pack index and docs: [veezee.io/docs/skills](https://veezee.io/docs/skills).

## Development

```
npm install
npm run build   # tsc -> dist/
npm test        # compiles test/ and runs node --test
npm pack --dry-run
```

CI should run exactly this sequence (`npm ci && npm run build && npm test`) on Node 20+; this package has no separate lint step and no network calls in its test suite.

## Docs

Full API reference: https://veezee.io/docs. SDK page: https://veezee.io/docs/sdk. CLI page: https://veezee.io/docs/cli. Hosted MCP servers (same tools, no install): https://veezee.io/docs/clients, listed in the [MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.veezee) as `io.veezee/linkedin`, `io.veezee/reddit`, and `io.veezee/x-twitter`.
