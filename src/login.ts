// `vz login`: browser-callback (default) and device-code (--device) flows. Split out of cli.ts
// so the pieces (URL building, the localhost callback server, device polling) are testable
// without spawning a child process. cli.ts stays thin dispatch over these exports.
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { VeezeeError } from "./client.js";
import type { DeviceCodeResult, DeviceTokenResult } from "./types.js";

export interface LoginResult {
  token: string;
  expires_at: number;
  email: string;
}

/** 32 hex chars of randomness, round-tripped through the callback URL to guard against a
 * mismatched or stale request hitting the local server. */
export function randomState(): string {
  return randomBytes(16).toString("hex");
}

/** Builds the browser login URL. `claim` (the local trial key's account_id, when one exists)
 * tells the server which trial account to attach the confirmed email to. */
export function buildLoginUrl(site: string, port: number, state: string, claim?: string): string {
  const url = new URL("/login", site);
  url.searchParams.set("redirect", `http://127.0.0.1:${port}/callback`);
  url.searchParams.set("state", state);
  if (claim) url.searchParams.set("claim", claim);
  return url.toString();
}

/** Best-effort opens `url` in the user's default browser. Never throws; the URL is always
 * printed too, so a failure here is silently harmless. */
export function openBrowser(url: string): void {
  try {
    if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // best effort; caller always prints the URL as a fallback
  }
}

export interface CallbackServerHandle {
  port: number;
  /** Resolves with the login result on a matching callback; rejects on a state mismatch, a
   * malformed callback, or the timeout. */
  result: Promise<LoginResult>;
  close: () => Promise<void>;
}

/** Starts a localhost-only HTTP server on an OS-assigned port. Resolves once listening; the
 * returned `result` promise settles when GET /callback arrives (or the timeout elapses). The
 * server closes itself after handling one request, success or failure. */
export function startCallbackServer(opts: { state: string; timeoutMs: number }): Promise<CallbackServerHandle> {
  return new Promise((resolveHandle) => {
    let settle!: { resolve: (r: LoginResult) => void; reject: (e: Error) => void };
    const result = new Promise<LoginResult>((resolve, reject) => {
      settle = { resolve, reject };
    });
    // A rejected `result` with no attached handler yet would otherwise surface as an unhandled
    // rejection warning between server start and the caller awaiting handle.result.
    result.catch(() => {});

    const close = (): Promise<void> => new Promise((r) => server.close(() => r()));

    const timer = setTimeout(() => {
      settle.reject(new Error("Timed out waiting for the browser login callback. Run `vz login` again."));
      void close();
    }, opts.timeoutMs);

    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404);
        res.end();
        return;
      }
      const state = url.searchParams.get("state");
      if (state !== opts.state) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("State mismatch.");
        clearTimeout(timer);
        settle.reject(new Error("Login callback state did not match. Run `vz login` again."));
        void close();
        return;
      }
      const token = url.searchParams.get("token");
      const expiresAt = url.searchParams.get("expires_at");
      const email = url.searchParams.get("email");
      if (!token || !expiresAt || !email) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("Missing token, expires_at, or email.");
        clearTimeout(timer);
        settle.reject(new Error("Login callback was missing token, expires_at, or email."));
        void close();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>Signed in. You can close this tab and return to your terminal.</body></html>");
      clearTimeout(timer);
      settle.resolve({ token, expires_at: Number(expiresAt), email });
      void close();
    });

    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolveHandle({ port, result, close });
    });
  });
}

export interface RunBrowserLoginOptions {
  site: string;
  claim?: string;
  openInBrowser: boolean;
  timeoutMs: number;
  write: (s: string) => void;
}

/** Runs the full browser-callback flow: start the local server, print (and try to open) the
 * login URL, then wait for the callback. */
export async function runBrowserLogin(opts: RunBrowserLoginOptions): Promise<LoginResult> {
  const state = randomState();
  const handle = await startCallbackServer({ state, timeoutMs: opts.timeoutMs });
  const url = buildLoginUrl(opts.site, handle.port, state, opts.claim);
  if (opts.openInBrowser) openBrowser(url);
  opts.write(`Opening your browser. If nothing opens, visit:\n${url}\n`);
  try {
    return await handle.result;
  } finally {
    await handle.close();
  }
}

/** The subset of VeezeeClient that device login needs; lets tests pass a fake client. */
export interface DeviceLoginClient {
  createDeviceCode(): Promise<DeviceCodeResult>;
  pollDeviceToken(args: { device_code: string }): Promise<DeviceTokenResult>;
}

export interface RunDeviceLoginOptions {
  write: (s: string) => void;
  sleep: (ms: number) => Promise<void>;
}

/** Runs the headless device-code flow (gh-style): print the code and verification URL, then
 * poll until "complete". Honors the server's advertised poll interval and backs off on
 * RATE_LIMITED using its retry_after_seconds. */
export async function runDeviceLogin(client: DeviceLoginClient, opts: RunDeviceLoginOptions): Promise<LoginResult> {
  const code = await client.createDeviceCode();
  opts.write(`First, copy this code: ${code.user_code}\n`);
  opts.write(`Then open ${code.verification_uri} in any browser and paste it.\n`);

  const deadline = Date.now() + code.expires_in * 1000;
  let interval = code.interval;
  while (Date.now() < deadline) {
    await opts.sleep(interval * 1000);
    let result: DeviceTokenResult;
    try {
      result = await client.pollDeviceToken({ device_code: code.device_code });
    } catch (err) {
      if (err instanceof VeezeeError && err.code === "RATE_LIMITED") {
        await opts.sleep((err.retry_after_seconds ?? interval) * 1000);
        continue;
      }
      throw err;
    }
    if (result.status === "complete") {
      return { token: result.token, expires_at: result.expires_at, email: result.email };
    }
    interval = result.interval;
  }
  throw new Error("Device login code expired before verification completed. Run `vz login --device` again.");
}
