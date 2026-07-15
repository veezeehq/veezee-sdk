// Tests for the management-token identity path: config.ts (updateConfig merge semantics,
// resolveMgmtToken precedence), login.ts (URL building, the localhost callback server, device
// polling), and the `vz login`/`vz keys` CLI commands (spawned as real child processes against
// local HTTP stubs, mirroring init.test.ts).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { VeezeeError } from "../src/client.js";
import { readConfig, resolveMgmtToken, updateConfig } from "../src/config.js";
import { buildLoginUrl, randomState, runDeviceLogin, startCallbackServer, type DeviceLoginClient } from "../src/login.js";
import { runCli, startStubServer, withTempConfigDir } from "./helpers.js";

// --- config.ts: updateConfig / resolveMgmtToken ---

test("updateConfig merges: adding mgmt_token preserves an existing key, and a later key update preserves mgmt_token", async () => {
  await withTempConfigDir(async () => {
    assert.equal(await updateConfig({ key: "vz_trial_a", key_hint: "vz_trial_…_a", account_id: "acc_1", upgrade_url: "https://veezee.io/upgrade?a" }), true);
    assert.equal(await updateConfig({ mgmt_token: "vzm_live_xyz", mgmt_token_expires_at: 99999999999, email: "a@example.com" }), true);

    const config = await readConfig();
    assert.equal(config?.key, "vz_trial_a", "mgmt_token update must not drop the existing key");
    assert.equal(config?.mgmt_token, "vzm_live_xyz");
    assert.equal(config?.email, "a@example.com");

    await updateConfig({ key: "vz_trial_b", key_hint: "vz_trial_…_b", account_id: "acc_1", upgrade_url: "https://veezee.io/upgrade?a" });
    const config2 = await readConfig();
    assert.equal(config2?.key, "vz_trial_b");
    assert.equal(config2?.mgmt_token, "vzm_live_xyz", "a key update must not drop the stored mgmt_token");
  });
});

test("updateConfig with a field set to undefined clears it (what `vz logout` uses)", async () => {
  await withTempConfigDir(async () => {
    await updateConfig({
      key: "vz_trial_a",
      key_hint: "h",
      account_id: "acc_1",
      upgrade_url: "u",
      mgmt_token: "vzm_live_x",
      mgmt_token_expires_at: 1,
      email: "a@example.com",
    });
    await updateConfig({ mgmt_token: undefined, mgmt_token_expires_at: undefined, email: undefined });

    const config = await readConfig();
    assert.equal(config?.key, "vz_trial_a", "logout must not clobber the data key");
    assert.equal("mgmt_token" in (config ?? {}), false);
    assert.equal("mgmt_token_expires_at" in (config ?? {}), false);
    assert.equal("email" in (config ?? {}), false);
  });
});

test("updateConfig writes a fresh file when none exists yet (vz login before vz init)", async () => {
  await withTempConfigDir(async () => {
    assert.equal(await updateConfig({ mgmt_token: "vzm_live_only", mgmt_token_expires_at: 99999999999, email: "solo@example.com" }), true);
    const config = await readConfig();
    assert.equal(config?.mgmt_token, "vzm_live_only");
    assert.equal(config?.email, "solo@example.com");
    assert.equal(config?.key, undefined);
  });
});

test("resolveMgmtToken precedence: explicit > VEEZEE_MGMT_TOKEN env > config file", async () => {
  await withTempConfigDir(async () => {
    await updateConfig({ mgmt_token: "vzm_live_fromconfig", mgmt_token_expires_at: Date.now() + 100_000 });
    assert.deepEqual(await resolveMgmtToken(), { token: "vzm_live_fromconfig", source: "config" });

    const prev = process.env.VEEZEE_MGMT_TOKEN;
    process.env.VEEZEE_MGMT_TOKEN = "vzm_live_fromenv";
    try {
      assert.deepEqual(await resolveMgmtToken(), { token: "vzm_live_fromenv", source: "env" });
      assert.deepEqual(await resolveMgmtToken("vzm_live_explicit"), { token: "vzm_live_explicit", source: "explicit" });
    } finally {
      if (prev === undefined) delete process.env.VEEZEE_MGMT_TOKEN;
      else process.env.VEEZEE_MGMT_TOKEN = prev;
    }
  });
});

test("resolveMgmtToken treats an expired config token as absent", async () => {
  await withTempConfigDir(async () => {
    await updateConfig({ mgmt_token: "vzm_live_stale", mgmt_token_expires_at: Date.now() - 1000 });
    assert.equal(await resolveMgmtToken(), null);
  });
});

test("resolveMgmtToken returns null with nothing resolvable", async () => {
  await withTempConfigDir(async () => {
    assert.equal(await resolveMgmtToken(), null);
  });
});

// --- login.ts: buildLoginUrl ---

test("buildLoginUrl sets an exact 127.0.0.1 redirect and state, and only adds claim when present", () => {
  const withClaim = new URL(buildLoginUrl("https://veezee.io", 54321, "deadbeef", "acc_123"));
  assert.equal(withClaim.origin + withClaim.pathname, "https://veezee.io/login");
  assert.equal(withClaim.searchParams.get("redirect"), "http://127.0.0.1:54321/callback");
  assert.equal(withClaim.searchParams.get("state"), "deadbeef");
  assert.equal(withClaim.searchParams.get("claim"), "acc_123");

  const noClaim = new URL(buildLoginUrl("https://veezee.io", 54321, "deadbeef"));
  assert.equal(noClaim.searchParams.has("claim"), false);
});

test("randomState returns 32 hex characters", () => {
  assert.match(randomState(), /^[0-9a-f]{32}$/);
});

// --- login.ts: startCallbackServer ---

test("startCallbackServer resolves on a matching-state callback and never leaves the server open", async () => {
  const handle = await startCallbackServer({ state: "abc123", timeoutMs: 5000 });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/callback?token=vzm_live_test&state=abc123&expires_at=1234567890000&email=a%40example.com`);
    assert.equal(res.status, 200);
    const result = await handle.result;
    assert.deepEqual(result, { token: "vzm_live_test", expires_at: 1234567890000, email: "a@example.com" });
  } finally {
    await handle.close();
  }
});

test("startCallbackServer rejects a mismatched-state callback with 400 and fails the pending result", async () => {
  const handle = await startCallbackServer({ state: "abc123", timeoutMs: 5000 });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/callback?token=vzm_live_x&state=WRONG&expires_at=1&email=a%40example.com`);
    assert.equal(res.status, 400);
    await assert.rejects(() => handle.result, /state/i);
  } finally {
    await handle.close();
  }
});

// --- login.ts: runDeviceLogin ---

test("runDeviceLogin polls pending, pending, complete and returns the token/email/expiry", async () => {
  let polls = 0;
  const fakeClient: DeviceLoginClient = {
    createDeviceCode: async () => ({
      device_code: "dc_1",
      user_code: "ABCD-1234",
      verification_uri: "https://veezee.io/device",
      expires_in: 300,
      interval: 5,
    }),
    pollDeviceToken: async () => {
      polls++;
      if (polls < 3) return { status: "pending", interval: 5 };
      return { status: "complete", token: "vzm_live_abc", expires_at: 999999, email: "a@example.com" };
    },
  };
  const writes: string[] = [];
  const sleeps: number[] = [];
  const result = await runDeviceLogin(fakeClient, {
    write: (s) => writes.push(s),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.deepEqual(result, { token: "vzm_live_abc", expires_at: 999999, email: "a@example.com" });
  assert.equal(polls, 3);
  assert.equal(sleeps.length, 3, "must sleep once per poll, including the first");
  assert.ok(writes.some((w) => w.includes("ABCD-1234")), "must print the user_code");
  assert.ok(writes.some((w) => w.includes("https://veezee.io/device")), "must print the verification_uri");
});

test("runDeviceLogin backs off on RATE_LIMITED using retry_after_seconds and keeps polling", async () => {
  let polls = 0;
  const fakeClient: DeviceLoginClient = {
    createDeviceCode: async () => ({ device_code: "dc_1", user_code: "X", verification_uri: "https://veezee.io/device", expires_in: 300, interval: 5 }),
    pollDeviceToken: async () => {
      polls++;
      if (polls === 1) {
        throw new VeezeeError({ code: "RATE_LIMITED", message: "Slow down.", doc_url: "https://veezee.io/docs/errors", is_retriable: true, retry_after_seconds: 2 });
      }
      return { status: "complete", token: "vzm_live_x", expires_at: 1, email: "a@example.com" };
    },
  };
  const sleeps: number[] = [];
  const result = await runDeviceLogin(fakeClient, {
    write: () => {},
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.equal(result.token, "vzm_live_x");
  assert.ok(sleeps.includes(2000), "must wait retry_after_seconds (in ms) on RATE_LIMITED");
});

// --- CLI: `vz keys` auth resolution ---

test("CLI: `vz keys list` with no management token exits 4 with a `vz login` hint", async () => {
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-keys-"));
  try {
    const result = await runCli(["keys", "list", "--base-url", "http://127.0.0.1:1"], { VEEZEE_CONFIG_DIR: configDir, VEEZEE_MGMT_TOKEN: "" });
    assert.equal(result.code, 4);
    assert.match(result.stderr, /vz login/);
  } finally {
    await rm(configDir, { recursive: true, force: true });
  }
});

// --- CLI: `vz login --device`, spawned against a local HTTP stub ---

test("CLI: `vz login --device` completes, stores a masked management token, and never prints the raw token", async () => {
  const rawToken = "vzm_live_" + "f".repeat(32);
  const server = await startStubServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.writeHead(200, { "content-type": "application/json" });
    if (url.pathname === "/v1/device/code") {
      res.end(JSON.stringify({ device_code: "dc_1", user_code: "ABCD-1234", verification_uri: "https://veezee.io/device", expires_in: 300, interval: 1 }));
    } else if (url.pathname === "/v1/device/token") {
      res.end(JSON.stringify({ status: "complete", token: rawToken, expires_at: Date.now() + 90 * 24 * 60 * 60 * 1000, email: "person@example.com" }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-login-"));
  try {
    const result = await runCli(["login", "--device", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /ABCD-1234/);
    assert.match(result.stdout, /Signed in as person@example\.com/);
    assert.ok(!result.stdout.includes(rawToken), "raw management token must never appear in stdout");
    assert.ok(!result.stderr.includes(rawToken), "raw management token must never appear in stderr");

    const stored = JSON.parse(await readFile(join(configDir, "config"), "utf8"));
    assert.equal(stored.mgmt_token, rawToken);
    assert.equal(stored.email, "person@example.com");
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});

test("CLI: `vz login --device` does not clobber an existing stored data key", async () => {
  const rawToken = "vzm_live_" + "a".repeat(32);
  const server = await startStubServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.writeHead(200, { "content-type": "application/json" });
    if (url.pathname === "/v1/device/code") {
      res.end(JSON.stringify({ device_code: "dc_2", user_code: "WXYZ-5678", verification_uri: "https://veezee.io/device", expires_in: 300, interval: 1 }));
    } else if (url.pathname === "/v1/device/token") {
      res.end(JSON.stringify({ status: "complete", token: rawToken, expires_at: Date.now() + 1000, email: "b@example.com" }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const configDir = await mkdtemp(join(tmpdir(), "veezee-cli-login-preserve-"));
  try {
    const configFile = join(configDir, "config");
    await writeFile(
      configFile,
      JSON.stringify({ key: "vz_trial_existing", key_hint: "vz_trial_…ting", account_id: "acc_9", upgrade_url: "https://veezee.io/upgrade?z" })
    );

    const result = await runCli(["login", "--device", "--base-url", server.baseUrl], { VEEZEE_CONFIG_DIR: configDir });
    assert.equal(result.code, 0, result.stderr);

    const stored = JSON.parse(await readFile(configFile, "utf8"));
    assert.equal(stored.key, "vz_trial_existing", "vz login must not clobber the stored data key");
    assert.equal(stored.mgmt_token, rawToken);
  } finally {
    await server.close();
    await rm(configDir, { recursive: true, force: true });
  }
});
