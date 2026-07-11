# Agent instructions for @veezee/sdk

Non-obvious rules only. Full docs: https://veezee.io/docs. Package docs: `README.md`.

## Install

```
npm install @veezee/sdk
```

Node 20+. Zero runtime dependencies.

## Getting a key

- Call `client.provision()` first if you have none. No signup, no card, 500 free credits.
- The returned `api_key` is shown exactly once and is stored on the client automatically. Subsequent calls on the same instance work without setting it again.
- To reuse a key across processes, read it from `VEEZEE_API_KEY` (or your own storage) and pass `new VeezeeClient({ apiKey })`.

## Idempotency

- Every metered call (`resolveUrl`, `getProfile`, `searchPeople`, `getCompany`, `getPosts`) sends one `Idempotency-Key` (UUID) and reuses it across the client's own internal retries. You do not need to generate or manage this yourself.
- If you retry a failed call manually (new client call, not the SDK's internal retry), it is a NEW logical call: do not try to force the same key.

## Errors

- Catch `VeezeeError` (exported from the package root). `err.message` is written as the next-turn instruction, not a log line: read and act on it.
- `err.is_retriable` tells you if the SDK already tried retrying; if it still threw, further blind retries by you will not help unless `err.code` is one of the retriable set.
- `err.code === "UNAUTHORIZED" | "PROVISION_REQUIRED"` means fix auth (call `provision()` or pass a key), not retry.

## Cost control

- `getProfile`'s first 2 sections are free with the base fetch; `searchPeople` at `limit: 30` costs less per-result than three `limit: 10` calls (paging re-prices from scratch).
- Pass `max_credits` on any metered call to cap its own spend: nothing is charged if the quote would exceed it.
- `getUsage()` is free and unmetered; call it to check balance before a batch.

## CLI

The package also installs a `veezee` bin (see `README.md` for commands). It reads the key from `--key` or `VEEZEE_API_KEY`, supports `--json` for machine output, and uses exit codes `0/1/2/4` (success/failure/usage-error/auth-required) so scripts can branch on them.
