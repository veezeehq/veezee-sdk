#!/usr/bin/env node
// The `veezee` CLI: noun-verb mirror of the REST/MCP tools (design-canon.md
// §2). Platform tools live under `veezee linkedin <verb>`; chassis tools
// (resolve-url, usage) are top-level. stdout = data, stderr = messages.
// Exit codes: 0 success, 1 failure, 2 usage error, 4 auth required.
import { SDK_VERSION, VeezeeClient, VeezeeError } from "./client.js";
import type { Freshness, ProfileSection } from "./types.js";

const NO_COLOR = Boolean(process.env.NO_COLOR) || !process.stdout.isTTY;

function bold(s: string): string {
  return NO_COLOR ? s : `\x1b[1m${s}\x1b[0m`;
}

const HELP = `${bold("veezee")} - CLI for the Veezee API (LinkedIn data for AI agents)

No API key needed to start: every command below works with no key under a small
free per-IP daily budget. Buy a key at https://veezee.io/upgrade when you hit the cap.

USAGE
  veezee <command> [subcommand] [args] [flags]

COMMANDS
  linkedin profile get <identifier>  fetch a person's LinkedIn profile
  linkedin search [flags]            search people on LinkedIn
  linkedin company get <identifier>  fetch a company's LinkedIn page
  linkedin posts get <identifier>    fetch recent posts by a person or company
  resolve-url <url>                  identify a LinkedIn URL (person/company/post)
  usage                              check credits, plan, and recent charges (requires a key)

GLOBAL FLAGS
  --json                 print the raw response envelope as JSON to stdout
  --key <apiKey>          API key (else read VEEZEE_API_KEY env var); omit for keyless calls
  --base-url <url>       override the API base URL (default https://api.veezee.io)
  -h, --help              show this help and exit 0

COMMAND FLAGS
  linkedin profile get --sections about,experience,education,skills --realtime
  linkedin search --keywords <text> --title <text> --company <text> --limit <n>

EXAMPLES
  veezee resolve-url https://www.linkedin.com/in/williamhgates
  veezee linkedin profile get williamhgates --sections experience,education
  veezee linkedin search --keywords "CTO" --company anthropic --limit 20
  veezee linkedin company get microsoft --json
  veezee linkedin posts get microsoft
  veezee usage --key vz_live_... --json

EXIT CODES
  0  success
  1  failure
  2  usage error (bad command/flags)
  4  auth required (no key, or UNAUTHORIZED/NOT_ENTITLED from the API)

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

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function exitCodeFor(err: VeezeeError): number {
  if (err.code === "UNAUTHORIZED" || err.code === "NOT_ENTITLED") return 4;
  return 1;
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

  const asJson = Boolean(flags.json);
  const baseUrl = typeof flags["base-url"] === "string" ? flags["base-url"] : undefined;
  const apiKey = typeof flags.key === "string" ? flags.key : process.env.VEEZEE_API_KEY;

  const [command, ...rest] = positionals;
  const client = new VeezeeClient({ apiKey, baseUrl, userAgent: `veezee-cli/${SDK_VERSION}` });

  try {
    switch (command) {
      case "linkedin": {
        const [sub, ...linkedinRest] = rest;
        switch (sub) {
          case "profile": {
            const [verb, identifier] = linkedinRest;
            if (verb !== "get" || !identifier) throw new UsageError("Usage: veezee linkedin profile get <identifier> [--sections a,b] [--realtime]");
            const sections = typeof flags.sections === "string" ? (flags.sections.split(",").filter(Boolean) as ProfileSection[]) : undefined;
            const freshness: Freshness | undefined = flags.realtime ? "realtime" : undefined;
            const envelope = await client.linkedin.getProfile({ identifier, sections, freshness });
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
            const limit = typeof flags.limit === "string" ? Number(flags.limit) : undefined;
            const envelope = await client.linkedin.searchPeople({
              keywords: typeof flags.keywords === "string" ? flags.keywords : undefined,
              title: typeof flags.title === "string" ? flags.title : undefined,
              current_company: typeof flags.company === "string" ? flags.company : undefined,
              limit,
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
            if (verb !== "get" || !identifier) throw new UsageError("Usage: veezee linkedin company get <identifier>");
            const envelope = await client.linkedin.getCompany({ identifier });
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
            if (verb !== "get" || !identifier) throw new UsageError("Usage: veezee linkedin posts get <identifier>");
            const envelope = await client.linkedin.getPosts({ identifier });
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

      case "resolve-url": {
        const url = rest[0];
        if (!url) throw new UsageError("Usage: veezee resolve-url <url>");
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
      process.stderr.write(`${err.message}\n`);
      process.exit(exitCodeFor(err));
    }
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

main();
