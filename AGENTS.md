# Agent instructions for @veezee/sdk

Non-obvious rules only. Full docs: https://veezee.io/docs. Package docs: `README.md`.

## Install

```
npm install @veezee/sdk
```

Node 20+. Zero runtime dependencies.

## Auth

- Every call needs a key, and getting one is a single free call: run `vz init` in a shell, or call `await client.mint()`. Both POST `https://api.veezee.io/v1/keys/mint` (no auth, no body, no signup) and store the key in `~/.veezee/config` (0600), never in stdout or a chat transcript.
- A call with no resolvable key throws `VeezeeError` with `code: "KEY_REQUIRED"` and `mint_url`: self-mint as above, then retry. Key resolution order: explicit `apiKey`/`--key` > `VEEZEE_API_KEY` env > `~/.veezee/config`.
- The key itself carries no allowance. The free tier is a per-IP, per-day budget (200 credits/day, recent data only, no realtime, first page only), metered against the calling IP.
- When the free tier runs out, calls throw a payment-fixable `VeezeeError` carrying `upgrade_url` (give it to your human, no login required). Paying credits the SAME key: nothing to reconfigure, the next call just works.
- The key spends; signing in adds a management token. `vz login` (browser callback, or `--device` for headless) proves an email and stores a `vzm_` token in `~/.veezee/config`; `client.listKeys/createKey/revokeKey/rotateKey/setBalanceAlert` need that token as `apiKey` and throw `code: "AUTH_REQUIRED"` without one. This is optional and separate from data calls: an agent that only fetches data never needs it.

## Idempotency

- Every metered call (`resolveUrl` and everything under `client.linkedin.*`) sends one `Idempotency-Key` (UUID) and reuses it across the client's own internal retries. You do not need to generate or manage this yourself.
- If you retry a failed call manually (new client call, not the SDK's internal retry), it is a NEW logical call: do not try to force the same key.

## Errors

- Catch `VeezeeError` (exported from the package root). `err.message` is written as the next-turn instruction, not a log line: read and act on it.
- `err.is_retriable` tells you if the SDK already tried retrying; if it still threw, further blind retries by you will not help unless `err.code` is one of the retriable set.
- `err.code === "KEY_REQUIRED"` means no key was sent: run `vz init` or `mint()`, then retry. `err.code === "AUTH_REQUIRED"` means a management call (keys/alert) had no management token: run `vz login`, then retry. `UNAUTHORIZED` means the key sent is invalid: fix auth, not retry. `TRIAL_CAP_EXCEEDED` means today's free tier is spent: wait `retry_after_seconds` or add credits at `upgrade_url` (the same key keeps working). `NOT_ENTITLED` means the account lacks that platform; it is not payment-fixable from inside the call.

## Cost control

- `client.linkedin.getProfile`'s first 2 sections are free with the base fetch; `client.linkedin.searchPeople` prices per page, and trial keys are capped at `limit: 10` per search (paying raises the cap on the same key).
- Pass `max_credits` on any metered call to cap its own spend: nothing is charged if the quote would exceed it.
- `getUsage()` is free, exempt from the rate limit, and works on every key, trial included; check the budget first, before a batch.

## CLI

The package also installs a `veezee` bin with `vz` as an alias (see `README.md` for commands: `vz init`, `veezee linkedin profile|search|company|posts`, `veezee usage`, `veezee resolve-url`, `vz login`, `vz keys list|create|revoke|rotate`, `vz alert`). Run `vz init` once to self-mint; after that the key resolves from `--key`, then `VEEZEE_API_KEY`, then `~/.veezee/config`. `--json` gives machine output, and exit codes are `0/1/2/4` (success/failure/usage-error/auth-required). Exit 4 with a `KEY_REQUIRED` message means run `vz init` and retry; exit 4 with an `AUTH_REQUIRED` message means run `vz login` and retry.
