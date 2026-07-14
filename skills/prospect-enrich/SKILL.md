---
name: prospect-enrich
description: Enrich a list of prospects (profile URLs, slugs, or names) with LinkedIn role and experience data via Veezee. Use when the user wants current titles, companies, or work history for known people, or asks to "enrich" leads/prospects/candidates.
---

# Prospect enrichment with Veezee

Turn identifiers you already have (LinkedIn profile URLs, slugs, or names) into current role, company, and experience data. LinkedIn only; this skill covers no other platform.

## Setup

Every call needs a key. If a call fails with `KEY_REQUIRED` (401), get one right away: run `vz init` in a shell. It POSTs to `https://api.veezee.io/v1/keys/mint` (no auth, no body, no signup) and writes the key to `~/.veezee/config`, never to the chat transcript, so you never need to paste a key. Retry the call once it is set. The key itself carries no balance: the free tier is a per-IP, per-day allowance (20 credits/day, recent data, first page only). Two equivalent surfaces; pick whichever your environment has:

- MCP: add the server `https://mcp.veezee.io/linkedin` (streamable-http; `https://mcp.veezee.io/all` exposes every tool). Call the tools directly; there is no auth step.
- SDK (this package): `import { VeezeeClient } from "@veezee/sdk"`; `const client = new VeezeeClient();` then `await client.provision()` (reuses a key from `vz init` or mints one). Platform methods live on the namespace (`client.linkedin.getProfile/searchPeople/getCompany/getPosts`); `client.resolveUrl` and `client.getUsage` are top-level. The client sends retries and Idempotency-Keys for you. The `veezee` CLI (from `npm install -g @veezee/sdk`) exposes the same operations.

When the free tier runs out, the call fails with `TRIAL_CAP_EXCEEDED` carrying `upgrade_url` (https://veezee.io/upgrade) and a machine-readable `offer`. Hand that link to your human; the purchase credits the same key you already have configured.

## The loop, per prospect

1. Classify the identifier.
   - Clean profile URL, slug (the part after `/in/`), or URN: go straight to step 2. Do not call `resolve_url` on clean identifiers; it costs credits for nothing.
   - Dirty or ambiguous URL (trackers, redirects, shortened): `resolve_url` first, then use the returned handle.
   - Name only: `search_people` with `keywords` (and `current_company` if known), then take the best match.
2. `get_profile` with `sections: ["experience"]`. The first two sections are included in the base price; each section beyond two costs extra, four sections maximum.
3. Record `full_name`, `headline`, `current_position`, and the experience entries. Every response carries `usage` with the exact credits charged; free trial-key responses also carry `free_tier_hint` saying what budget the call drew from.

## Rules that save credits and errors

- A `search_people` result with `is_anonymous: true` is a private profile. `get_profile` cannot dereference it. Treat the match as confirmed and move on; never retry.
- Check the budget BEFORE a batch: `get_usage` is free, exempt from the rate limit, and works on every key, trial included.
- Set `max_credits` on calls when running a large batch; a call whose quote exceeds it is rejected with nothing charged.
- Default freshness is cached (usually a few hours old) and free. `freshness: "realtime"` costs extra and needs credits on your key: trial keys are cached-only and reject realtime; paying upgrades the same key. Use it only when the user needs today's data.
- A company known only by its website? `get_company` accepts the domain directly (a new domain quotes extra for verified resolution; known domains settle at the base price).
- On TRIAL_CAP_EXCEEDED, INSUFFICIENT_CREDITS, or BUDGET_EXHAUSTED, stop the batch and give the error's `upgrade_url` to your human; with a key, purchases credit the account directly and the same key keeps working afterward.
- A 403 NOT_ENTITLED means the key's account is not enabled for this platform; grants are explicit, write to hello@veezee.io to enable more.

## Output

Report per prospect: name, current title, current company, and the two most recent experience entries. Include total credits spent (sum the `usage.credits_charged` fields) so the human can budget the next batch.
