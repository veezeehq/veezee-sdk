// Local persistence for a self-provisioned key: `vz init` and client.provision() write the
// minted key to ~/.veezee/config (JSON, mode 0600) so agents don't need to hold it in shell
// history or re-mint on every run. Node-only (needs a home directory and a filesystem); every
// export here degrades to a no-op (false/null) in other runtimes (browsers, edge workers) rather
// than throwing, since the SDK itself is runtime-agnostic (see client.ts).
export interface StoredConfig {
  key: string;
  key_hint: string;
  account_id: string;
  upgrade_url: string;
}

function isNode(): boolean {
  return typeof process !== "undefined" && Boolean((process as { versions?: { node?: string } }).versions?.node);
}

// VEEZEE_CONFIG_DIR overrides ~/.veezee (used by tests; also a reasonable escape hatch for
// anyone who wants the key elsewhere, e.g. a container with a read-only home).
async function configDir(): Promise<string> {
  if (isNode() && process.env.VEEZEE_CONFIG_DIR) return process.env.VEEZEE_CONFIG_DIR;
  const os = await import("node:os");
  const path = await import("node:path");
  return path.join(os.homedir(), ".veezee");
}

/** Full path to the config file, e.g. ~/.veezee/config. */
export async function configFilePath(): Promise<string> {
  const path = await import("node:path");
  return path.join(await configDir(), "config");
}

/** Reads the persisted key. Returns null when absent, unparsable, or in a non-Node runtime. */
export async function readConfig(): Promise<StoredConfig | null> {
  if (!isNode()) return null;
  try {
    const fs = await import("node:fs/promises");
    const raw = await fs.readFile(await configFilePath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredConfig>;
    return typeof parsed.key === "string" && parsed.key ? (parsed as StoredConfig) : null;
  } catch {
    return null;
  }
}

/** Writes the key to the config file (0600), creating the directory (0700) first if needed.
 * Returns true on success, false when persistence is impossible: no filesystem (non-Node
 * runtimes) or a write error (e.g. permission denied). Never throws. */
export async function writeConfig(data: StoredConfig): Promise<boolean> {
  if (!isNode()) return false;
  try {
    const fs = await import("node:fs/promises");
    const dir = await configDir();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const file = await configFilePath();
    await fs.writeFile(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    // mkdir's `mode` only applies when it creates the directory, so a pre-existing
    // looser-permissioned ~/.veezee would otherwise stay that way; chmod explicitly.
    await fs.chmod(dir, 0o700);
    await fs.chmod(file, 0o600);
    return true;
  } catch {
    return false;
  }
}

/** Masks a raw key the way the mint endpoint's key_hint does, for keys that arrived via
 * VEEZEE_API_KEY (no stored hint to reuse). */
export function maskKey(key: string): string {
  const prefixMatch = key.match(/^([a-z0-9]+_[a-z0-9]+_)/i);
  const prefix = prefixMatch ? prefixMatch[1] : "";
  return `${prefix}…${key.slice(-4)}`;
}

export interface ResolvedKey {
  key: string;
  source: "explicit" | "env" | "config";
  /** Only set when source is "config": the stored hint, so callers don't need to re-mask. */
  key_hint?: string;
}

/** Resolves an API key by precedence: explicit > VEEZEE_API_KEY env > ~/.veezee/config. The CLI
 * and client.provision() both call this so they never disagree about which key is active. */
export async function resolveApiKey(explicit?: string): Promise<ResolvedKey | null> {
  if (explicit) return { key: explicit, source: "explicit" };
  if (isNode() && process.env.VEEZEE_API_KEY) return { key: process.env.VEEZEE_API_KEY, source: "env" };
  const stored = await readConfig();
  return stored ? { key: stored.key, source: "config", key_hint: stored.key_hint } : null;
}
