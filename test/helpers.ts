// Shared test helpers: temp config dirs, env var scoping, a local HTTP stub server, and
// spawning the compiled CLI as a real child process. Used by init.test.ts and login.test.ts.
// Not itself a *.test.js file, so `node --test dist-test/test/*.test.js` never runs it directly.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const CLI_PATH = fileURLToPath(new URL("../src/cli.js", import.meta.url));

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Runs a callback with VEEZEE_CONFIG_DIR pointed at a fresh temp dir, cleaning up after. */
export async function withTempConfigDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "veezee-config-"));
  const prev = process.env.VEEZEE_CONFIG_DIR;
  process.env.VEEZEE_CONFIG_DIR = dir;
  try {
    return await fn(dir);
  } finally {
    if (prev === undefined) delete process.env.VEEZEE_CONFIG_DIR;
    else process.env.VEEZEE_CONFIG_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  }
}

/** Runs a callback with VEEZEE_API_KEY set (or unset), restoring the prior value after. */
export async function withEnvKey<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.VEEZEE_API_KEY;
  if (value === undefined) delete process.env.VEEZEE_API_KEY;
  else process.env.VEEZEE_API_KEY = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.VEEZEE_API_KEY;
    else process.env.VEEZEE_API_KEY = prev;
  }
}

export interface StubServer {
  baseUrl: string;
  hits: () => number;
  close: () => Promise<void>;
}

export async function startStubServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<StubServer> {
  let count = 0;
  const server = createServer((req, res) => {
    count++;
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    hits: () => count,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Spawns the compiled CLI (dist-test/src/cli.js) as a real child process. VEEZEE_API_KEY is
 * always stripped so ambient env can't leak a key into the test. */
export async function runCli(args: string[], extraEnv: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  const env = { ...process.env, ...extraEnv };
  delete env.VEEZEE_API_KEY;
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], { env });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}
