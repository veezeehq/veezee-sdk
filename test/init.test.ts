// Tests for the key-first self-provisioning path: config.ts (local persistence),
// client.mint() (library flow), and the `vz init` CLI command (spawned as a real
// child process against a local HTTP mint stub, so these exercise the actual compiled
// dist-test/src/cli.js end to end, not just the TS source).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { VeezeeClient, VeezeeError } from "../src/client.js";
import { maskKey, readConfig, resolveApiKey, writeConfig } from "../src/config.js";
import type { MintKeyResult } from "../src/types.js";
import { jsonResponse, runCli, startStubServer, withEnvKey, withTempConfigDir } from "./helpers.js";

function mintResult(overrides: Partial<MintKeyResult> = {}): MintKeyResult {
  return {
    key: "vz_trial_" + "a1b2c3d4e5f6".repeat(4),
    key_hint: "vz_trial_…e5f6",
    account_id: "acc_test123",
    plan: "trial",
    free_tier: { credits_per_ip_day: 200, freshness: "recent", first_page_only: true },
    upgrade_url: "https://veezee.io/upgrade?account=acc_test123&token=tok_abc",
    setup: {
      env: "export VEEZEE_API_KEY=vz_trial_...",
      rest: "curl -H 'Authorization: Bearer vz_trial_...' https://api.veezee.io/v1/linkedin/resolve-url",
      mcp: { url: "https://mcp.veezee.io/all", headers: { Authorization: "Bearer vz_trial_..." } },
    },
    note: "Free trial key. Add credits any time; the same key keeps working.",
    docs: "https://veezee.io/agent-setup",
    ...overrides,
  };
}

// --- config.ts ---

test("writeConfig persists the key at 0600 inside a 0700 directory; readConfig reads it back", async () => {
  await withTempConfigDir(async (dir) => {
    const data = { key: "vz_trial_abc123", key_hint: "vz_trial_…c123", account_id: "acc_1", upgrade_url: "https://veezee.io/upgrade?a" };
    assert.equal(await writeConfig(data), true);

    const file = join(dir, "config");
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.deepEqual(await readConfig(), data);
  });
});

test("readConfig returns null when no config file exists", async () => {
  await withTempConfigDir(async () => {
    assert.equal(await readConfig(), null);
  });
});

test("resolveApiKey precedence: explicit > VEEZEE_API_KEY env > config file", async () => {
  await withTempConfigDir(async () => {
    await writeConfig({ key: "vz_trial_fromconfig", key_hint: "vz_trial_…nfig", account_id: "acc_2", upgrade_url: "https://veezee.io/upgrade?b" });
    assert.deepEqual(await resolveApiKey(), { key: "vz_trial_fromconfig", source: "config", key_hint: "vz_trial_…nfig" });

    await withEnvKey("vz_live_fromenv", async () => {
      assert.deepEqual(await resolveApiKey(), { key: "vz_live_fromenv", source: "env" });
      assert.deepEqual(await resolveApiKey("vz_live_explicit"), { key: "vz_live_explicit", source: "explicit" });
    });
  });
});

test("resolveApiKey returns null with no explicit key, env var, or config file", async () => {
  await withTempConfigDir(async () => {
    await withEnvKey(undefined, async () => {
      assert.equal(await resolveApiKey(), null);
    });
  });
});

test("maskKey keeps the prefix and last 4 chars, hides the middle", () => {
  assert.equal(maskKey("vz_trial_abcdef0123456789"), "vz_trial_…6789");
  assert.equal(maskKey("vz_live_ffff"), "vz_live_…ffff");
});

// --- client.mint() ---

test("client.mint() reuses an explicit apiKey without minting", async () => {
  await withTempConfigDir(async () => {
    let mintCalls = 0;
    const client = new VeezeeClient({
      apiKey: "vz_live_explicit123",
      fetch: async () => {
        mintCalls++;
        throw new Error("must not mint when a key is already set");
      },
    });
    const result = await client.mint();
    assert.equal(mintCalls, 0);
    assert.deepEqual(result, { key_hint: "vz_live_…t123", created: false, source: "explicit" });
    assert.equal(client.apiKey, "vz_live_explicit123");
  });
});

test("client.mint() reuses VEEZEE_API_KEY over minting when no explicit key is set", async () => {
  await withTempConfigDir(async () => {
    await withEnvKey("vz_live_fromenv1234", async () => {
      let mintCalls = 0;
      const client = new VeezeeClient({
        fetch: async () => {
          mintCalls++;
          throw new Error("must not mint when VEEZEE_API_KEY is already set");
        },
      });
      const result = await client.mint();
      assert.equal(mintCalls, 0);
      assert.equal(result.created, false);
      assert.equal(result.source, "env");
      assert.equal(client.apiKey, "vz_live_fromenv1234");
    });
  });
});

test("client.mint() mints and persists a key when none is resolvable, and never sends auth on the mint call", async () => {
  await withTempConfigDir(async () => {
    await withEnvKey(undefined, async () => {
      const minted = mintResult();
      const seen: { path?: string; method?: string; auth?: string } = {};
      const client = new VeezeeClient({
        fetch: async (url, init) => {
          seen.path = new URL(String(url)).pathname;
          seen.method = init?.method;
          seen.auth = (init?.headers as Record<string, string>).authorization;
          return jsonResponse(200, minted);
        },
      });
      const result = await client.mint();
      assert.equal(seen.path, "/v1/keys/mint");
      assert.equal(seen.method, "POST");
      assert.equal(seen.auth, undefined, "mint must not send an Authorization header");
      assert.deepEqual(result, {
        key_hint: minted.key_hint,
        account_id: minted.account_id,
        upgrade_url: minted.upgrade_url,
        created: true,
        source: "minted",
      });
      assert.equal(client.apiKey, minted.key);

      assert.deepEqual(await readConfig(), {
        key: minted.key,
        key_hint: minted.key_hint,
        account_id: minted.account_id,
        upgrade_url: minted.upgrade_url,
      });
    });
  });
});

test("a KEY_REQUIRED error from a data call carries mint_url on the thrown VeezeeError", async () => {
  const client = new VeezeeClient({
    fetch: async () =>
      jsonResponse(401, {
        code: "KEY_REQUIRED",
        message: "This call needs a key. Run `vz init` to mint a free one.",
        doc_url: "https://veezee.io/docs/errors",
        is_retriable: false,
        mint_url: "https://api.veezee.io/v1/keys/mint",
      }),
  });
  await assert.rejects(
    () => client.resolveUrl({ url: "https://www.linkedin.com/in/example" }),
    (err: unknown) => {
      assert.ok(err instanceof VeezeeError);
      assert.equal(err.code, "KEY_REQUIRED");
      assert.equal(err.mint_url, "https://api.veezee.io/v1/keys/mint");
      assert.match(err.message, /vz init/);
      return true;
    }
  );
});

// --- `vz init` CLI, spawned against a local HTTP stub ---

test("CLI: `vz init` mints a key, writes 0600 config, and never prints the raw key", async () => {
  const minted = mintResult();
  const server = await startStubServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(minted));
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const result = await runCli(["init", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Minted a free trial key\./);
    assert.ok(result.stdout.includes(minted.key_hint));
    assert.ok(!result.stdout.includes(minted.key), "raw key must never appear in stdout");
    assert.ok(!result.stderr.includes(minted.key), "raw key must never appear in stderr");

    const file = join(configDir, "config");
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const stored = JSON.parse(await readFile(file, "utf8"));
    assert.equal(stored.key, minted.key);
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI: `vz init` is idempotent; re-running without --force reports 'already configured' and does not re-mint", async () => {
  const minted = mintResult();
  const server = await startStubServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(minted));
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const first = await runCli(["init", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir });
    assert.equal(first.code, 0, first.stderr);

    const second = await runCli(["init", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir });
    assert.equal(second.code, 0, second.stderr);
    assert.match(second.stdout, /Already configured/);
    assert.ok(!second.stdout.includes(minted.key), "raw key must never appear in stdout");
    assert.equal(server.hits(), 1, "the second `vz init` must not hit the mint endpoint again");
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI: `vz init --force` re-mints and overwrites the stored key", async () => {
  let call = 0;
  const server = await startStubServer((req, res) => {
    call++;
    const body = mintResult({ key: `vz_trial_call${call}` + "0".repeat(40), key_hint: `vz_trial_…call${call}` });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const first = await runCli(["init", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir });
    assert.equal(first.code, 0, first.stderr);
    const firstStored = JSON.parse(await readFile(join(configDir, "config"), "utf8"));

    const second = await runCli(["init", "--force", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir });
    assert.equal(second.code, 0, second.stderr);
    assert.equal(server.hits(), 2);

    const secondStored = JSON.parse(await readFile(join(configDir, "config"), "utf8"));
    assert.notEqual(secondStored.key, firstStored.key);
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI: `vz init --json` prints key_hint/account_id/upgrade_url/config_path but never the raw key", async () => {
  const minted = mintResult();
  const server = await startStubServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(minted));
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const result = await runCli(["init", "--json", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir });
    assert.equal(result.code, 0, result.stderr);
    assert.ok(!result.stdout.includes(minted.key), "raw key must never appear in --json stdout");

    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.key_hint, minted.key_hint);
    assert.equal(parsed.account_id, minted.account_id);
    assert.equal(parsed.upgrade_url, minted.upgrade_url);
    assert.equal(parsed.config_path, join(configDir, "config"));
    assert.ok(!("key" in parsed));
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI: `vz init` exits non-zero with a clear message when the mint endpoint keeps rate-limiting", async () => {
  const server = await startStubServer((req, res) => {
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: "RATE_LIMITED", message: "Slow down.", doc_url: "https://veezee.io/docs/errors", is_retriable: true, retry_after_seconds: 0 }));
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const result = await runCli(["init", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Could not mint a key/);
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

// --- CLI: `vz init` is login-aware (design-doc §2.6) ---

test("CLI: `vz init` with a stored management token creates a key on the signed-in account instead of minting", async () => {
  const created = { account_id: "acc_signedin", key_id: "key_abc123", label: "cli", api_key: "vz_live_" + "a1b2c3".repeat(6) };
  const seen: { path?: string; method?: string; auth?: string } = {};
  const server = await startStubServer((req, res) => {
    seen.path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    seen.method = req.method;
    seen.auth = req.headers.authorization;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(created));
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const result = await runCli(["init", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir, VEEZEE_MGMT_TOKEN: "vzm_live_test123" });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(seen.path, "/v1/keys");
    assert.equal(seen.method, "POST");
    assert.equal(seen.auth, "Bearer vzm_live_test123");
    assert.match(result.stdout, /Created a key on your signed-in account/);
    assert.ok(!result.stdout.includes(created.api_key), "raw key must never appear in stdout");

    const stored = JSON.parse(await readFile(join(configDir, "config"), "utf8"));
    assert.equal(stored.key, created.api_key);
    assert.equal(stored.account_id, created.account_id);
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI: `vz init` with no stored management token mints exactly as before", async () => {
  const minted = mintResult();
  let mintHits = 0;
  const server = await startStubServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (path === "/v1/keys/mint") mintHits++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(minted));
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const result = await runCli(["init", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir, VEEZEE_MGMT_TOKEN: "" });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Minted a free trial key\./);
    assert.equal(mintHits, 1);

    const stored = JSON.parse(await readFile(join(configDir, "config"), "utf8"));
    assert.equal(stored.key, minted.key);
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI: `vz init` falls back to minting when the stored management token is rejected (401)", async () => {
  const minted = mintResult();
  const server = await startStubServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (path === "/v1/keys") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ code: "UNAUTHORIZED", message: "Management token is invalid or expired.", doc_url: "https://veezee.io/docs/errors", is_retriable: false })
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(minted));
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const result = await runCli(["init", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir, VEEZEE_MGMT_TOKEN: "vzm_live_stale" });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stderr, /Stored sign-in expired.*vz login/s);
    assert.match(result.stdout, /Minted a free trial key\./);

    const stored = JSON.parse(await readFile(join(configDir, "config"), "utf8"));
    assert.equal(stored.key, minted.key);
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI: `vz init` with a token whose identity owns several accounts prints the server message and exits non-zero without minting", async () => {
  let mintHits = 0;
  const server = await startStubServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (path === "/v1/keys/mint") mintHits++;
    if (path === "/v1/keys") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          code: "INVALID_INPUT",
          message: "This identity owns several accounts; pass account_id. Try acc_1 or acc_2.",
          doc_url: "https://veezee.io/docs/errors",
          is_retriable: false,
        })
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({}));
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const result = await runCli(["init", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir, VEEZEE_MGMT_TOKEN: "vzm_live_multi" });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /several accounts/);
    assert.equal(mintHits, 0, "must not fall back to minting on INVALID_INPUT");
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI: a KEY_REQUIRED error from a data call points at `vz init`, exit code 4", async () => {
  const server = await startStubServer((req, res) => {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        code: "KEY_REQUIRED",
        message: "This call needs a key.",
        doc_url: "https://veezee.io/docs/errors",
        is_retriable: false,
        mint_url: "https://api.veezee.io/v1/keys/mint",
      })
    );
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-init-"));
  try {
    const result = await runCli(["resolve-url", "https://www.linkedin.com/in/example", "--base-url", server.baseUrl], {
      VEEZEE_CONFIG_DIR: configDir,
    });
    assert.equal(result.code, 4);
    assert.match(result.stderr, /vz init/);
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});
