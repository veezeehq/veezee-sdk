#!/usr/bin/env node
// The `veezee` CLI: noun-verb mirror of the REST/MCP tools (design-canon.md
// §2). Platform tools live under `veezee <linkedin|reddit|x> <verb>`; chassis
// tools (resolve-url, usage) are top-level. stdout = data, stderr = messages.
// Exit codes: 0 success, 1 failure, 2 usage error, 4 auth required.
import { SDK_VERSION, VeezeeClient, VeezeeError } from "./client.js";
import { configFilePath, maskKey, readConfig, resolveApiKey, resolveMgmtToken, updateConfig, type ResolvedKey } from "./config.js";
import { runBrowserLogin, runDeviceLogin, type LoginResult } from "./login.js";
import type {
  Freshness,
  MintKeyResult,
  ProfileSection,
  RedditPostDetail,
  RedditRange,
  RedditSearchSort,
  RedditSearchType,
  RedditSubredditSort,
  RedditThreadSort,
  RedditUserSection,
  XIdentifierBy,
  XSearchType,
  XTimelineMode,
} from "./types.js";

const NO_COLOR = Boolean(process.env.NO_COLOR) || !process.stdout.isTTY;

function bold(s: string): string {
  return NO_COLOR ? s : `\x1b[1m${s}\x1b[0m`;
}

const HELP = `${bold("veezee")} - CLI for the Veezee API (LinkedIn, Reddit, and X data for AI agents)

Every call needs a key. Run 'vz init' once to mint a free trial key and store
it in ~/.veezee/config; every command below then works with no extra flags.
Free tier: 200 credits/IP/day, recent data, first page only. Buy credits any
time at https://veezee.io/upgrade; that upgrade credits the same key.
The key spends; signing in adds a management token for key management.

USAGE
  veezee <command> [subcommand] [args] [flags]
  vz <command> ...                   vz is the same CLI, three keystrokes shorter

COMMANDS
  init [--force]                     mint a free trial key and store it locally (idempotent);
                                      signed in (vz login)? creates the key on your account instead
  linkedin profile get <identifier>  fetch a person's LinkedIn profile
  linkedin search [flags]            search people on LinkedIn
  linkedin company get <identifier>  fetch a company's LinkedIn page
  linkedin posts get <identifier>    fetch recent posts by a person or company
  reddit search <query> [flags]      search Reddit posts, comments, subreddits, or users
  reddit subreddit <name> [flags]    fetch subreddit details
  reddit subreddit-posts <name> [flags]  fetch a subreddit's posts
  reddit user <username> [flags]     fetch a Reddit user
  reddit post <ids> [flags]          fetch Reddit posts by id, with optional discussion thread
  reddit resolve-url <url>           identify a Reddit URL
  x search <query> [flags]           search X (formerly Twitter)
  x profile <identifier> [flags]     fetch an X profile
  x tweets <identifier> [flags]      fetch an account's tweets
  x tweet <tweet_id>                 fetch one tweet with full metrics
  x resolve-url <url>                identify an X URL
  resolve-url <url>                  identify a LinkedIn URL (person/company/post)
  usage                              check credits, plan, and recent charges (requires a key)
  login [--device] [--no-browser]    sign in and store a management token (idempotent identity)
  logout                             clear the locally stored management token
  keys list [--account <id>]         list this account's keys
  keys create [--label <name>] [--account <id>]  create a key; api_key is shown once
  keys revoke <key_id> [--account <id>]  revoke a key
  keys rotate <key_id> [--account <id>]  rotate a key's secret; api_key is shown once
  alert <threshold|off> [--account <id>]  set or clear the low-balance email alert

GLOBAL FLAGS
  --json                 print the raw response envelope as JSON to stdout; errors print their
                         machine-readable shape as JSON too
  --max-credits <n>      cap a data call's spend in credits; an over-quote call fails with
                         nothing charged and reports credits_required
  --version              print the CLI version and exit 0
  --key <apiKey>          API key; else VEEZEE_API_KEY env var; else ~/.veezee/config from 'vz init'
  --base-url <url>       override the API base URL (default https://api.veezee.io)
  -h, --help              show this help and exit 0

COMMAND FLAGS
  init --force            re-mint a key even if one is already configured, overwriting it
  linkedin profile get --sections about,experience,education,skills --realtime
  linkedin search --keywords <text> --title <text> --company <text> --past-company <text>
                  --school <text> --first-name <text> --last-name <text> --limit <n>
                  --cursor <c> --freshness recent|realtime
  reddit search --type posts|comments|subreddits|users --sort <val> --range <val> --cursor <c>
  reddit subreddit --include-settings
  reddit subreddit-posts --sort <val> --range <val> --cursor <c>
  reddit user --sections comments,posts,subreddits
  reddit post --detail concise|full --comment-id <id> --sort <val> --cursor <c>
  x search --type recent|popular|people --cursor <c>
  x profile --by screen_name|id
  x tweets --mode posts|posts_and_replies|highlights --no-retweets --cursor <c>
  login --device          headless code-entry flow instead of a browser callback
  login --no-browser      print the login URL only; do not try to open a browser
  keys/alert --key <vzm_...>  management token; else VEEZEE_MGMT_TOKEN env; else 'vz login'

EXAMPLES
  vz init
  vz init --json
  vz resolve-url https://www.linkedin.com/in/williamhgates
  vz linkedin profile get williamhgates --sections experience,education
  vz linkedin search --keywords "CTO" --company anthropic --limit 20
  vz linkedin company get microsoft --json
  vz linkedin posts get microsoft
  vz reddit search "notion alternative" --type comments
  vz reddit subreddit selfhosted --include-settings
  vz reddit subreddit-posts selfhosted --sort new
  vz reddit user spez --sections comments,subreddits
  vz reddit post t3_1tbups6,t3_1tbuneg
  vz reddit resolve-url https://redd.it/1tbups6
  vz x search "veezee api"
  vz x profile nasa
  vz x tweets nasa --mode posts_and_replies --no-retweets
  vz x tweet 2054497961162478079
  vz x resolve-url https://x.com/nasa/status/2054497961162478079
  vz usage --key vz_live_... --json
  vz login
  vz login --device
  vz keys list
  vz keys create --label "prod key"
  vz keys revoke key_abc123
  vz alert 500
  vz alert off
  vz logout

EXIT CODES
  0  success
  1  failure
  2  usage error (bad command, unknown flag, or INVALID_INPUT from the API)
  4  auth required (no key/token, or UNAUTHORIZED/NOT_ENTITLED/KEY_REQUIRED/AUTH_REQUIRED from the API)

Docs: https://veezee.io/docs
`;

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[name] = next;
        i++;
      } else {
        flags[name] = true;
      }
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, flags };
}

class UsageError extends Error {}

// Strict flags: every command names what it understands; anything else is a
// hard usage error (exit 2). The old parser silently swallowed unknown flags,
// so a typo'd --max-credits or an unwired --school no-opped invisibly --
// worse than not existing (2026-07-15 doc-flow audit).
const GLOBAL_FLAGS = ["json", "key", "base-url", "help", "version"];
function checkFlags(flags: Record<string, string | boolean>, ...allowed: string[]): void {
  const ok = new Set([...GLOBAL_FLAGS, ...allowed]);
  for (const name of Object.keys(flags)) {
    if (!ok.has(name)) {
      throw new UsageError(`Unknown flag --${name}. Flags for this command: ${[...ok].map((f) => `--${f}`).join(", ")}`);
    }
  }
}

/** --max-credits <n>: per-call spend cap, forwarded as max_credits. */
function maxCreditsFlag(flags: Record<string, string | boolean>): number | undefined {
  const v = flags["max-credits"];
  if (v === undefined) return undefined;
  const n = typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new UsageError("--max-credits needs a positive number, e.g. --max-credits 20");
  return n;
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function exitCodeFor(err: VeezeeError): number {
  if (err.code === "UNAUTHORIZED" || err.code === "NOT_ENTITLED" || err.code === "KEY_REQUIRED" || err.code === "AUTH_REQUIRED") return 4;
  if (err.code === "INVALID_INPUT") return 2; // bad flag value = usage error, per the documented taxonomy
  return 1;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Resolves a vzm_ management token for the keys/alert commands, or fails the command with the
 * standard exit-4 auth-required message. `--key` only counts here when it looks like a
 * management token (vzm_...); a data key passed by mistake falls through to the other sources. */
async function requireMgmtToken(explicitKeyFlag: string | undefined): Promise<string> {
  const explicit = explicitKeyFlag && explicitKeyFlag.startsWith("vzm_") ? explicitKeyFlag : undefined;
  const resolved = await resolveMgmtToken(explicit);
  if (!resolved) {
    process.stderr.write(`Run 'vz login' first, or pass --key vzm_...\n`);
    process.exit(4);
  }
  return resolved.token;
}

/** `vz init`: mint (or reuse) a key and store it in ~/.veezee/config. Never prints the raw key.
 * Signed in (a stored/env vzm_ management token resolves)? create the key on that account
 * instead of minting a fresh one, so `vz login` then `vz init` doesn't end up owning two
 * accounts. A rejected token falls back to the mint path with one stderr note. */
async function runInit(client: VeezeeClient, existing: ResolvedKey | null, opts: { force: boolean; asJson: boolean }): Promise<void> {
  const path = await configFilePath();

  if (!opts.force && existing) {
    const hint = existing.key_hint ?? maskKey(existing.key);
    if (opts.asJson) {
      printJson({ already_configured: true, source: existing.source, key_hint: hint, config_path: path });
    } else {
      process.stdout.write(`Already configured (source: ${existing.source}).\n`);
      process.stdout.write(`Key: ${hint}\n`);
      process.stdout.write(`Config: ${path}\n`);
      process.stdout.write(`Add credits any time: https://veezee.io/upgrade -- adding credits upgrades this same key.\n`);
      process.stdout.write(`Run 'vz init --force' to mint a new key instead.\n`);
    }
    return;
  }

  const mgmtToken = await resolveMgmtToken(undefined);
  if (mgmtToken) {
    try {
      const email = (await readConfig())?.email;
      const mgmtClient = new VeezeeClient({ apiKey: mgmtToken.token, baseUrl: client.baseUrl, userAgent: client.userAgent });
      const created = await mgmtClient.createKey({ label: "cli" });
      const key_hint = maskKey(created.api_key);
      // upgrade_url absent: the mgmt response doesn't carry one, and inventing one would be wrong;
      // clear any stale value a prior mint may have left (updateConfig only merges, doesn't reset).
      const persisted = await updateConfig({ key: created.api_key, key_hint, account_id: created.account_id, upgrade_url: undefined });
      if (!persisted) {
        process.stderr.write(`Created a key but could not write ${path}. Fix permissions on its directory and run 'vz init' again.\n`);
        process.exit(1);
      }
      if (opts.asJson) {
        printJson({ created: true, key_hint, account_id: created.account_id, config_path: path });
      } else {
        process.stdout.write(`Created a key on your signed-in account${email ? ` (${email})` : ""}.\n`);
        process.stdout.write(`Key: ${key_hint}\n`);
        process.stdout.write(`Config: ${path}\n`);
      }
      return;
    } catch (err) {
      if (err instanceof VeezeeError && (err.code === "UNAUTHORIZED" || err.code === "AUTH_REQUIRED")) {
        process.stderr.write(`Stored sign-in expired; minted a fresh key instead. Run 'vz login' to sign in again.\n`);
        // fall through to the mint path below
      } else if (err instanceof VeezeeError) {
        // e.g. INVALID_INPUT when the identity owns several accounts: never guess one.
        process.stderr.write(`${err.message}\n`);
        process.exit(exitCodeFor(err));
      } else {
        process.stderr.write(`Could not create a key: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(1);
      }
    }
  }

  let minted: MintKeyResult;
  try {
    minted = await client.mintKey();
  } catch (err) {
    if (err instanceof VeezeeError) {
      process.stderr.write(`Could not mint a key: ${err.message}\n`);
      if (err.is_retriable) process.stderr.write(`This looks transient -- wait a moment and run 'vz init' again.\n`);
      process.exit(1);
    }
    process.stderr.write(`Could not mint a key: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }

  const persisted = await updateConfig({
    key: minted.key,
    key_hint: minted.key_hint,
    account_id: minted.account_id,
    upgrade_url: minted.upgrade_url,
  });
  if (!persisted) {
    process.stderr.write(`Minted a key but could not write ${path}. Fix permissions on its directory and run 'vz init' again.\n`);
    process.exit(1);
  }

  if (opts.asJson) {
    printJson({
      created: true,
      key_hint: minted.key_hint,
      account_id: minted.account_id,
      upgrade_url: minted.upgrade_url,
      config_path: path,
    });
  } else {
    const ft = minted.free_tier;
    process.stdout.write(`Minted a free trial key.\n`);
    process.stdout.write(`Key: ${minted.key_hint}\n`);
    process.stdout.write(`Config: ${path}\n`);
    process.stdout.write(`Free tier: ${ft.credits_per_ip_day} credits/IP/day, ${ft.freshness} data${ft.first_page_only ? ", first page only" : ""}.\n`);
    process.stdout.write(`Add credits any time: ${minted.upgrade_url} -- adding credits upgrades this same key.\n`);
  }
}

/** `vz login [--device] [--no-browser]`: proves an email and stores a vzm_ management token in
 * ~/.veezee/config. Never prints the raw token, only a masked hint. */
async function runLogin(baseUrl: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  const site = process.env.VEEZEE_SITE_URL || "https://veezee.io";
  const write = (s: string) => process.stdout.write(s);
  const loginClient = new VeezeeClient({ baseUrl, userAgent: `veezee-cli/${SDK_VERSION}` });

  let result: LoginResult;
  if (flags.device) {
    result = await runDeviceLogin(loginClient, { write, sleep });
  } else {
    const claim = (await readConfig())?.account_id;
    result = await runBrowserLogin({ site, claim, openInBrowser: !flags["no-browser"], timeoutMs: 10 * 60_000, write });
  }

  const persisted = await updateConfig({
    mgmt_token: result.token,
    mgmt_token_expires_at: result.expires_at,
    email: result.email,
  });
  const path = await configFilePath();
  if (!persisted) {
    process.stderr.write(`Signed in but could not write ${path}. The token is held in memory only for this process.\n`);
  }
  process.stdout.write(`Signed in as ${result.email}.\n`);
  process.stdout.write(`Management token: ${maskKey(result.token)} (expires ${new Date(result.expires_at).toISOString().slice(0, 10)})\n`);
  process.stdout.write(`Config: ${path}\n`);
  process.stdout.write(`Try: vz keys list\n`);
}

/** `vz logout`: clears the locally stored management token. Does not revoke it server-side. */
async function runLogout(): Promise<void> {
  await updateConfig({ mgmt_token: undefined, mgmt_token_expires_at: undefined, email: undefined });
  process.stdout.write(`Signed out. The management token is cleared locally.\n`);
  process.stdout.write(`It still works until it expires; revoke it from the dashboard if you need it invalidated now.\n`);
}

/** `vz keys list|create|revoke|rotate`. All four share management-token auth resolution and an
 * `--account <id>` override. */
async function runKeys(
  sub: string | undefined,
  args: string[],
  flags: Record<string, string | boolean>,
  baseUrl: string | undefined,
  asJson: boolean
): Promise<void> {
  const token = await requireMgmtToken(typeof flags.key === "string" ? flags.key : undefined);
  const client = new VeezeeClient({ apiKey: token, baseUrl, userAgent: `veezee-cli/${SDK_VERSION}` });
  const account_id = typeof flags.account === "string" ? flags.account : undefined;

  switch (sub) {
    case "list": {
      const result = await client.listKeys({ account_id });
      if (asJson) {
        printJson(result);
        return;
      }
      for (const k of result.keys) {
        process.stdout.write(`${k.label ?? "unnamed"}  ${k.key_hint ?? "-"}  ${k.id}  ${new Date(k.created_at).toISOString().slice(0, 10)}\n`);
      }
      return;
    }

    case "create": {
      const label = typeof flags.label === "string" ? flags.label : undefined;
      const result = await client.createKey({ label, account_id });
      if (asJson) {
        printJson(result);
        return;
      }
      process.stderr.write(`Shown once, store it now.\n`);
      process.stdout.write(`${result.api_key}\n`);
      return;
    }

    case "revoke": {
      const keyId = args[0];
      if (!keyId) throw new UsageError("Usage: veezee keys revoke <key_id> [--account <id>]");
      const result = await client.revokeKey({ key_id: keyId, account_id });
      if (asJson) {
        printJson(result);
        return;
      }
      process.stdout.write(`Revoked ${result.key_id}.\n`);
      return;
    }

    case "rotate": {
      const keyId = args[0];
      if (!keyId) throw new UsageError("Usage: veezee keys rotate <key_id> [--account <id>]");
      const result = await client.rotateKey({ key_id: keyId, account_id });
      if (asJson) {
        printJson(result);
        return;
      }
      process.stderr.write(`Shown once, store it now.\n`);
      process.stdout.write(`${result.api_key}\n`);
      return;
    }

    default:
      throw new UsageError(`Usage: veezee keys <list|create|revoke|rotate> ...\n\n${HELP}`);
  }
}

/** `vz alert <threshold|off>`: sets or clears the low-balance email alert. */
async function runAlert(arg: string | undefined, flags: Record<string, string | boolean>, baseUrl: string | undefined, asJson: boolean): Promise<void> {
  if (!arg) throw new UsageError("Usage: veezee alert <threshold|off> [--account <id>]");
  const threshold = arg === "off" ? null : Number(arg);
  if (threshold !== null && !Number.isFinite(threshold)) throw new UsageError("Usage: veezee alert <threshold|off> [--account <id>]");

  const token = await requireMgmtToken(typeof flags.key === "string" ? flags.key : undefined);
  const client = new VeezeeClient({ apiKey: token, baseUrl, userAgent: `veezee-cli/${SDK_VERSION}` });
  const account_id = typeof flags.account === "string" ? flags.account : undefined;
  const result = await client.setBalanceAlert({ threshold, account_id });
  if (asJson) {
    printJson(result);
    return;
  }
  process.stdout.write(result.alert_threshold === null ? "Balance alert turned off.\n" : `Balance alert set at ${result.alert_threshold} credits.\n`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    process.stdout.write(HELP);
    process.exit(0);
  }

  const { positionals, flags } = parseArgs(argv);
  if (flags.help) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  if (flags.version) {
    process.stdout.write(`${SDK_VERSION}\n`);
    process.exit(0);
  }

  const asJson = Boolean(flags.json);
  const baseUrl = typeof flags["base-url"] === "string" ? flags["base-url"] : undefined;
  const explicitKey = typeof flags.key === "string" ? flags.key : undefined;
  const resolvedKey = await resolveApiKey(explicitKey);
  const apiKey = resolvedKey?.key;

  const [command, ...rest] = positionals;
  const client = new VeezeeClient({ apiKey, baseUrl, userAgent: `veezee-cli/${SDK_VERSION}` });

  try {
    switch (command) {
      case "init": {
        checkFlags(flags, "force");
        await runInit(client, resolvedKey, { force: Boolean(flags.force), asJson });
        return;
      }

      case "login": {
        checkFlags(flags, "device", "no-browser");
        await runLogin(baseUrl, flags);
        return;
      }

      case "logout": {
        checkFlags(flags);
        await runLogout();
        return;
      }

      case "keys": {
        checkFlags(flags, "label", "account");
        const [sub, ...keysRest] = rest;
        await runKeys(sub, keysRest, flags, baseUrl, asJson);
        return;
      }

      case "alert": {
        checkFlags(flags, "account");
        await runAlert(rest[0], flags, baseUrl, asJson);
        return;
      }

      case "linkedin": {
        const [sub, ...linkedinRest] = rest;
        switch (sub) {
          case "profile": {
            const [verb, identifier] = linkedinRest;
            if (verb !== "get" || !identifier) throw new UsageError("Usage: veezee linkedin profile get <identifier> [--sections a,b] [--realtime] [--max-credits <n>]");
            checkFlags(flags, "sections", "realtime", "max-credits");
            const sections = typeof flags.sections === "string" ? (flags.sections.split(",").filter(Boolean) as ProfileSection[]) : undefined;
            const freshness: Freshness | undefined = flags.realtime ? "realtime" : undefined;
            const envelope = await client.linkedin.getProfile({ identifier, sections, freshness, max_credits: maxCreditsFlag(flags) });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              process.stdout.write(`${c.full_name}${c.headline ? `: ${c.headline}` : ""}\n`);
              if (c.location?.name) process.stdout.write(`location: ${c.location.name}\n`);
              if (c.current_position?.company_name) process.stdout.write(`current: ${c.current_position.company_name}\n`);
              process.stdout.write(`url: ${c.url}\n`);
              process.stdout.write(`credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "search": {
            checkFlags(flags, "keywords", "title", "company", "past-company", "school", "first-name", "last-name", "limit", "cursor", "freshness", "max-credits");
            const limit = typeof flags.limit === "string" ? Number(flags.limit) : undefined;
            const envelope = await client.linkedin.searchPeople({
              keywords: typeof flags.keywords === "string" ? flags.keywords : undefined,
              title: typeof flags.title === "string" ? flags.title : undefined,
              current_company: typeof flags.company === "string" ? flags.company : undefined,
              past_company: typeof flags["past-company"] === "string" ? flags["past-company"] : undefined,
              school: typeof flags.school === "string" ? flags.school : undefined,
              first_name: typeof flags["first-name"] === "string" ? flags["first-name"] : undefined,
              last_name: typeof flags["last-name"] === "string" ? flags["last-name"] : undefined,
              cursor: typeof flags.cursor === "string" ? flags.cursor : undefined,
              freshness: typeof flags.freshness === "string" ? (flags.freshness as Freshness) : undefined,
              limit,
              max_credits: maxCreditsFlag(flags),
            });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              for (const p of c.results) {
                process.stdout.write(`${p.name}${p.position ? `: ${p.position}` : ""}${p.is_anonymous ? " (private)" : ""}\n`);
              }
              process.stdout.write(`\n${c.returned_count} of ${c.total_matches ?? "?"} matches. credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "company": {
            const [verb, identifier] = linkedinRest;
            if (verb !== "get" || !identifier) throw new UsageError("Usage: veezee linkedin company get <identifier> [--max-credits <n>]");
            checkFlags(flags, "max-credits");
            const envelope = await client.linkedin.getCompany({ identifier, max_credits: maxCreditsFlag(flags) });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              process.stdout.write(`${c.name}${c.industry.length ? `: ${c.industry.join(", ")}` : ""}\n`);
              if (c.headquarters?.name) process.stdout.write(`hq: ${c.headquarters.name}\n`);
              if (c.employee_count_range) process.stdout.write(`employees: ${c.employee_count_range}\n`);
              process.stdout.write(`url: ${c.url}\n`);
              process.stdout.write(`credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "posts": {
            const [verb, identifier] = linkedinRest;
            if (verb !== "get" || !identifier) throw new UsageError("Usage: veezee linkedin posts get <identifier> [--max-credits <n>]");
            checkFlags(flags, "cursor", "max-credits");
            const envelope = await client.linkedin.getPosts({ identifier, cursor: typeof flags.cursor === "string" ? flags.cursor : undefined, max_credits: maxCreditsFlag(flags) });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              for (const post of c.results) {
                const preview = (post.text ?? "").replace(/\s+/g, " ").slice(0, 100);
                process.stdout.write(`[${post.created_at ?? "?"}] ${preview}${preview.length === 100 ? "…" : ""}\n`);
              }
              process.stdout.write(`\n${c.returned_count} posts. credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          default:
            throw new UsageError(`Usage: veezee linkedin <profile|search|company|posts> ...\n\n${HELP}`);
        }
      }

      case "reddit": {
        const [sub, ...redditRest] = rest;
        switch (sub) {
          case "search": {
            const query = redditRest[0];
            if (!query) throw new UsageError("Usage: veezee reddit search <query> [--type posts|comments|subreddits|users] [--sort <val>] [--range <val>] [--max-credits <n>]");
            checkFlags(flags, "type", "sort", "range", "cursor", "max-credits");
            const envelope = await client.reddit.search({
              query,
              type: typeof flags.type === "string" ? (flags.type as RedditSearchType) : undefined,
              sort: typeof flags.sort === "string" ? (flags.sort as RedditSearchSort) : undefined,
              range: typeof flags.range === "string" ? (flags.range as RedditRange) : undefined,
              cursor: typeof flags.cursor === "string" ? flags.cursor : undefined,
              max_credits: maxCreditsFlag(flags),
            });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              if (c.type === "posts" && c.posts) {
                for (const p of c.posts) process.stdout.write(`${p.title ?? "(no title)"}${p.author ? ` by ${p.author}` : ""} [${p.upvotes ?? 0} upvotes, ${p.comment_count ?? 0} comments]\n`);
              } else if (c.type === "comments" && c.comments) {
                for (const cm of c.comments) {
                  const preview = (cm.content ?? "").replace(/\s+/g, " ").slice(0, 100);
                  process.stdout.write(`${preview}${preview.length === 100 ? "…" : ""}\n`);
                }
              } else if (c.type === "subreddits" && c.subreddits) {
                for (const s of c.subreddits) process.stdout.write(`r/${s.name}${s.subscribers !== null ? ` (${s.subscribers} subscribers)` : ""}\n`);
              } else if (c.type === "users" && c.users) {
                for (const u of c.users) process.stdout.write(`u/${u.username}${u.karma !== null ? ` (${u.karma} karma)` : ""}\n`);
              }
              process.stdout.write(`\n${c.returned_count} results. credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "subreddit": {
            const subredditName = redditRest[0];
            if (!subredditName) throw new UsageError("Usage: veezee reddit subreddit <name> [--include-settings] [--max-credits <n>]");
            checkFlags(flags, "include-settings", "max-credits");
            const envelope = await client.reddit.getSubreddit({ subreddit_name: subredditName, include_settings: Boolean(flags["include-settings"]), max_credits: maxCreditsFlag(flags) });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              process.stdout.write(`r/${c.name}${c.title ? `: ${c.title}` : ""}\n`);
              if (c.subscribers !== null) process.stdout.write(`subscribers: ${c.subscribers}\n`);
              if (c.active_users !== null) process.stdout.write(`active now: ${c.active_users}\n`);
              process.stdout.write(`url: ${c.url}\n`);
              process.stdout.write(`credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "subreddit-posts": {
            const subredditName = redditRest[0];
            if (!subredditName) throw new UsageError("Usage: veezee reddit subreddit-posts <name> [--sort <val>] [--range <val>] [--include-promoted] [--max-credits <n>]");
            checkFlags(flags, "sort", "range", "include-promoted", "cursor", "max-credits");
            const envelope = await client.reddit.getSubredditPosts({
              subreddit_name: subredditName,
              sort: typeof flags.sort === "string" ? (flags.sort as RedditSubredditSort) : undefined,
              range: typeof flags.range === "string" ? (flags.range as RedditRange) : undefined,
              include_promoted: flags["include-promoted"] ? true : undefined,
              cursor: typeof flags.cursor === "string" ? flags.cursor : undefined,
              max_credits: maxCreditsFlag(flags),
            });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              for (const p of c.results) process.stdout.write(`${p.title ?? "(no title)"}${p.author ? ` by ${p.author}` : ""} [${p.upvotes ?? 0} upvotes, ${p.comment_count ?? 0} comments]\n`);
              process.stdout.write(`\n${c.returned_count} posts. credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "user": {
            const username = redditRest[0];
            if (!username) throw new UsageError("Usage: veezee reddit user <username> [--sections comments,posts,subreddits] [--max-credits <n>]");
            checkFlags(flags, "sections", "max-credits");
            const sections = typeof flags.sections === "string" ? (flags.sections.split(",").filter(Boolean) as RedditUserSection[]) : undefined;
            const envelope = await client.reddit.getUser({ username, sections, max_credits: maxCreditsFlag(flags) });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              process.stdout.write(`u/${c.username}${c.karma !== null ? ` (${c.karma} karma)` : ""}\n`);
              if (c.followers !== null) process.stdout.write(`followers: ${c.followers}\n`);
              process.stdout.write(`url: ${c.url}\n`);
              process.stdout.write(`credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "post": {
            const idsArg = redditRest[0];
            if (!idsArg) throw new UsageError("Usage: veezee reddit post <id1,id2,...> [--detail concise|full] [--comment-id <id>] [--sort <val>] [--max-credits <n>]");
            checkFlags(flags, "detail", "comment-id", "sort", "cursor", "max-credits");
            const postIds = idsArg.split(",").filter(Boolean);
            const envelope = await client.reddit.getPost({
              post_ids: postIds,
              detail: typeof flags.detail === "string" ? (flags.detail as RedditPostDetail) : undefined,
              comment_id: typeof flags["comment-id"] === "string" ? flags["comment-id"] : undefined,
              sort: typeof flags.sort === "string" ? (flags.sort as RedditThreadSort) : undefined,
              cursor: typeof flags.cursor === "string" ? flags.cursor : undefined,
              max_credits: maxCreditsFlag(flags),
            });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              for (const p of c.posts) {
                const preview = (p.content ?? "").replace(/\s+/g, " ").slice(0, 100);
                process.stdout.write(`${p.title ?? "(no title)"}\n${preview}${preview.length === 100 ? "…" : ""}\n`);
              }
              if (c.comments) process.stdout.write(`\n${c.comments.length} comments in the discussion tree.\n`);
              process.stdout.write(`credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "resolve-url": {
            const url = redditRest[0];
            if (!url) throw new UsageError("Usage: veezee reddit resolve-url <url>");
            checkFlags(flags);
            const envelope = await client.reddit.resolveUrl({ url });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              process.stdout.write(`type: ${c.type}\nid: ${c.id ?? "-"}\nhandle: ${c.handle ?? "-"}\ncanonical_url: ${c.canonical_url ?? "-"}\n`);
            }
            return;
          }

          default:
            throw new UsageError(`Usage: veezee reddit <search|subreddit|subreddit-posts|user|post|resolve-url> ...\n\n${HELP}`);
        }
      }

      case "x": {
        const [sub, ...xRest] = rest;
        switch (sub) {
          case "search": {
            const query = xRest[0];
            if (!query) throw new UsageError("Usage: veezee x search <query> [--type recent|popular|people] [--max-credits <n>]");
            checkFlags(flags, "type", "cursor", "max-credits");
            const envelope = await client.x.search({
              query,
              type: typeof flags.type === "string" ? (flags.type as XSearchType) : undefined,
              cursor: typeof flags.cursor === "string" ? flags.cursor : undefined,
              max_credits: maxCreditsFlag(flags),
            });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              if (c.type === "people" && c.people) {
                for (const p of c.people) process.stdout.write(`@${p.screen_name ?? "?"}${p.name ? ` (${p.name})` : ""}\n`);
              } else if (c.tweets) {
                for (const t of c.tweets) {
                  const preview = (t.text ?? "").replace(/\s+/g, " ").slice(0, 100);
                  process.stdout.write(`[${t.created_at ?? "?"}] @${t.author?.screen_name ?? "?"}: ${preview}${preview.length === 100 ? "…" : ""}\n`);
                }
              }
              process.stdout.write(`\n${c.returned_count} results. credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "profile": {
            const identifier = xRest[0];
            if (!identifier) throw new UsageError("Usage: veezee x profile <identifier> [--by screen_name|id] [--max-credits <n>]");
            checkFlags(flags, "by", "max-credits");
            const envelope = await client.x.getProfile({ identifier, by: typeof flags.by === "string" ? (flags.by as XIdentifierBy) : undefined, max_credits: maxCreditsFlag(flags) });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              process.stdout.write(`@${c.screen_name}${c.name ? ` (${c.name})` : ""}\n`);
              if (c.description) process.stdout.write(`${c.description}\n`);
              if (c.followers !== null) process.stdout.write(`followers: ${c.followers}\n`);
              process.stdout.write(`url: ${c.url}\n`);
              process.stdout.write(`credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "tweets": {
            const identifier = xRest[0];
            if (!identifier) throw new UsageError("Usage: veezee x tweets <identifier> [--mode posts|posts_and_replies|highlights] [--no-retweets] [--max-credits <n>]");
            checkFlags(flags, "mode", "no-retweets", "cursor", "max-credits");
            const envelope = await client.x.getTweets({
              identifier,
              mode: typeof flags.mode === "string" ? (flags.mode as XTimelineMode) : undefined,
              include_retweets: flags["no-retweets"] ? false : undefined,
              cursor: typeof flags.cursor === "string" ? flags.cursor : undefined,
              max_credits: maxCreditsFlag(flags),
            });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              for (const t of c.results) {
                const preview = (t.text ?? "").replace(/\s+/g, " ").slice(0, 100);
                process.stdout.write(`[${t.created_at ?? "?"}] ${preview}${preview.length === 100 ? "…" : ""}\n`);
              }
              process.stdout.write(`\n${c.returned_count} tweets. credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "tweet": {
            const tweetId = xRest[0];
            if (!tweetId) throw new UsageError("Usage: veezee x tweet <tweet_id> [--max-credits <n>]");
            checkFlags(flags, "max-credits");
            const envelope = await client.x.getTweet({ tweet_id: tweetId, max_credits: maxCreditsFlag(flags) });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              process.stdout.write(`@${c.author?.screen_name ?? "?"}: ${c.text ?? ""}\n`);
              process.stdout.write(`likes: ${c.likes ?? 0}  retweets: ${c.retweets ?? 0}  replies: ${c.replies ?? 0}  views: ${c.views ?? 0}\n`);
              process.stdout.write(`url: ${c.url ?? "-"}\n`);
              process.stdout.write(`credits charged: ${envelope.usage.credits_charged}\n`);
            }
            return;
          }

          case "resolve-url": {
            const url = xRest[0];
            if (!url) throw new UsageError("Usage: veezee x resolve-url <url>");
            checkFlags(flags);
            const envelope = await client.x.resolveUrl({ url });
            if (asJson) {
              printJson(envelope);
            } else {
              const c = envelope.common;
              process.stdout.write(`type: ${c.type}\nid: ${c.id ?? "-"}\nhandle: ${c.handle ?? "-"}\ncanonical_url: ${c.canonical_url ?? "-"}\n`);
            }
            return;
          }

          default:
            throw new UsageError(`Usage: veezee x <search|profile|tweets|tweet|resolve-url> ...\n\n${HELP}`);
        }
      }

      case "resolve-url": {
        const url = rest[0];
        if (!url) throw new UsageError("Usage: veezee resolve-url <url>");
        checkFlags(flags);
        const envelope = await client.resolveUrl({ url });
        if (asJson) {
          printJson(envelope);
        } else {
          const c = envelope.common;
          process.stdout.write(`type: ${c.type}\nid: ${c.id ?? "-"}\nhandle: ${c.handle ?? "-"}\ncanonical_url: ${c.canonical_url ?? "-"}\n`);
        }
        return;
      }

      case "usage": {
        checkFlags(flags);
        const envelope = await client.getUsage();
        if (asJson) {
          printJson(envelope);
        } else {
          const c = envelope.common;
          process.stdout.write(`plan: ${c.plan}\nplatforms: ${c.platforms.join(", ")}\nbalance: ${c.balance_remaining}\n`);
          if (c.claim_url) process.stdout.write(`claim_url: ${c.claim_url}\n`);
          process.stdout.write(`upgrade_url: ${c.upgrade_url}\n`);
          process.stdout.write(`manage_url: ${c.manage_url}\n`);
        }
        return;
      }

      default:
        throw new UsageError(`Unknown command: ${command}\n\n${HELP}`);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      fail(err.message);
    }
    if (err instanceof VeezeeError) {
      // --json promises machine-readable output; that must hold on errors
      // too, or code parsing stdout gets nothing exactly when it matters.
      if (asJson) printJson(err.toShape());
      process.stderr.write(`${err.message}\n`);
      if (err.code === "KEY_REQUIRED") {
        process.stderr.write(`Run 'vz init' to mint a free trial key, then retry.\n`);
      } else if (err.code === "AUTH_REQUIRED") {
        process.stderr.write(`Run 'vz login' to add a management token, then retry.\n`);
      }
      process.exit(exitCodeFor(err));
    }
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

main();
