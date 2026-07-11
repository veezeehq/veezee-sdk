---
name: prospect-enrich
description: Enrich a list of prospects (profile URLs, slugs, or names) with LinkedIn role and experience data via Veezee. Use when the user wants current titles, companies, or work history for known people, or asks to "enrich" leads/prospects/candidates.
---

# Prospect enrichment with Veezee

Turn identifiers you already have (LinkedIn profile URLs, slugs, or names) into current role, company, and experience data. LinkedIn only; this skill covers no other platform.

## Setup (once)

Two equivalent surfaces; pick whichever your environment has:

- MCP: add the server `https://mcp.veezee.io/mcp` (streamable-http). No key needed to start: call the `provision` tool once; it returns an `api_key` (store it; it is shown exactly once), a `claim_url`, and an `upgrade_url`. Later calls in the same MCP session authenticate automatically.
- SDK (this package): `import { VeezeeClient } from "@veezee/sdk"`; `const client = new VeezeeClient(); await client.provision();` issues the same key, or pass `{ apiKey }` if one exists. The client sends retries and Idempotency-Keys for you. The `veezee` CLI (from `npm install -g @veezee/sdk`) exposes the same operations.

## The loop, per prospect

1. Classify the identifier.
   - Clean profile URL, slug (the part after `/in/`), or URN: go straight to step 2. Do not call `resolve_url` on clean identifiers; it costs credits for nothing.
   - Dirty or ambiguous URL (trackers, redirects, shortened): `resolve_url` first, then use the returned handle.
   - Name only: `search_people` with `keywords` (and `current_company` if known), then take the best match.
2. `get_profile` with `sections: ["experience"]`. The first two sections are included in the base price; each section beyond two costs extra, four sections maximum.
3. Record `full_name`, `headline`, `current_position`, and the experience entries. Every response carries `usage` with the exact credits charged and balance remaining.

## Rules that save credits and errors

- A `search_people` result with `is_anonymous: true` is a private profile. `get_profile` cannot dereference it. Treat the match as confirmed and move on; never retry.
- Check the budget BEFORE a batch: `get_usage` is free and exempt from the rate limit. Do not discover an empty balance mid-run.
- Set `max_credits` on calls when running a large batch; a call whose quote exceeds it is rejected with nothing charged.
- Default freshness is cached (usually a few hours old) and free. `freshness: "realtime"` costs extra and trial keys get five realtime fetches total; use it only when the user needs today's data.
- A company known only by its website? `get_company` accepts the domain directly (a new domain quotes extra for verified resolution; known domains settle at the base price).
- On INSUFFICIENT_CREDITS or BUDGET_EXHAUSTED, stop the batch and give the error's `upgrade_url` to your human; purchases credit the account directly and you continue afterward with the same key.

## Output

Report per prospect: name, current title, current company, and the two most recent experience entries. Include total credits spent (sum the `usage.credits_charged` fields) so the human can budget the next batch.
