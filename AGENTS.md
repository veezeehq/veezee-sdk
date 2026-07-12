# Agent instructions for @veezee/sdk

Non-obvious rules only. Full docs: https://veezee.io/docs. Package docs: `README.md`.

## Install

```
npm install @veezee/sdk
```

Node 20+. Zero runtime dependencies.

## Auth

- No key needed to start: `new VeezeeClient()` with no arguments calls keyless under a small free per-IP daily budget (recent data only, no realtime).
- There is no provisioning step. When the free budget runs out, calls throw a payment-fixable `VeezeeError` carrying `upgrade_url`: buy a key at https://veezee.io/upgrade (shown exactly once at checkout), then pass `new VeezeeClient({ apiKey })` (or read it from `VEEZEE_API_KEY`).
- `getUsage()` is the one call that always needs a key; a keyless caller has no account to report on.

## Idempotency

- Every metered call (`resolveUrl` and everything under `client.linkedin.*`) sends one `Idempotency-Key` (UUID) and reuses it across the client's own internal retries. You do not need to generate or manage this yourself.
- If you retry a failed call manually (new client call, not the SDK's internal retry), it is a NEW logical call: do not try to force the same key.

## Errors

- Catch `VeezeeError` (exported from the package root). `err.message` is written as the next-turn instruction, not a log line: read and act on it.
- `err.is_retriable` tells you if the SDK already tried retrying; if it still threw, further blind retries by you will not help unless `err.code` is one of the retriable set.
- `err.code === "UNAUTHORIZED"` means fix auth (pass a valid key), not retry. `TRIAL_CAP_EXCEEDED` means the free budget is spent: wait `retry_after_seconds` or buy a key at `upgrade_url`. `NOT_ENTITLED` means the account lacks that platform; it is not payment-fixable from inside the call.

## Cost control

- `client.linkedin.getProfile`'s first 2 sections are free with the base fetch; `client.linkedin.searchPeople` prices per page, and keyless/trial callers are capped at `limit: 10` per search (a paid key raises the cap).
- Pass `max_credits` on any metered call to cap its own spend: nothing is charged if the quote would exceed it.
- With a key, `getUsage()` is free and unmetered; call it to check balance before a batch.

## CLI

The package also installs a `veezee` bin (see `README.md` for commands: `veezee linkedin profile|search|company|posts`, `veezee usage`, `veezee resolve-url`). It reads the key from `--key` or `VEEZEE_API_KEY` (both optional: keyless works), supports `--json` for machine output, and uses exit codes `0/1/2/4` (success/failure/usage-error/auth-required) so scripts can branch on them.
