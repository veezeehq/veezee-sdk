// Typed fetch wrapper over the Veezee REST API (public/openapi.json).
// Node 20 baseline: uses global fetch, crypto.randomUUID, AbortController.
import type {
  CheckoutArgs,
  CheckoutResult,
  CompanyEnvelope,
  Freshness,
  GetCompanyArgs,
  GetPostsArgs,
  GetProfileArgs,
  OfferV1,
  PeopleSearchEnvelope,
  PersonEnvelope,
  PostsEnvelope,
  ResolveUrlArgs,
  SearchPeopleArgs,
  UrlResolutionEnvelope,
  UsageEnvelope,
  VeezeeErrorShape,
} from "./types.js";

const DEFAULT_BASE_URL = "https://api.veezee.io";
// Keep in sync with package.json "version"; the test suite asserts they match.
export const SDK_VERSION = "0.2.0";
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;
const RETRIABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

/** Typed error thrown for any non-2xx response; mirrors the problem+json body. */
export class VeezeeError extends Error implements VeezeeErrorShape {
  code: VeezeeErrorShape["code"];
  param?: string;
  doc_url: string;
  is_retriable: boolean;
  retry_after_seconds?: number;
  valid_values?: string[];
  claim_url?: string;
  upgrade_url?: string;
  credits_required?: number;
  offer?: OfferV1;

  constructor(shape: VeezeeErrorShape) {
    super(shape.message);
    this.name = "VeezeeError";
    this.code = shape.code;
    this.param = shape.param;
    this.doc_url = shape.doc_url;
    this.is_retriable = shape.is_retriable;
    this.retry_after_seconds = shape.retry_after_seconds;
    this.valid_values = shape.valid_values;
    this.claim_url = shape.claim_url;
    this.upgrade_url = shape.upgrade_url;
    this.credits_required = shape.credits_required;
    this.offer = shape.offer;
  }

  toShape(): VeezeeErrorShape {
    return {
      code: this.code,
      message: this.message,
      param: this.param,
      doc_url: this.doc_url,
      is_retriable: this.is_retriable,
      retry_after_seconds: this.retry_after_seconds,
      valid_values: this.valid_values,
      claim_url: this.claim_url,
      upgrade_url: this.upgrade_url,
      credits_required: this.credits_required,
      offer: this.offer,
    };
  }
}

export interface VeezeeClientOptions {
  /** Paid key (vz_live_) from a browser purchase, or an existing vz_trial_ key. Sent as
   * 'Authorization: Bearer <key>'. Omit entirely to call keyless: the data routes work with
   * no key under a small per-IP daily budget, so `new VeezeeClient()` is a complete starting
   * point. Buy a key at https://veezee.io/upgrade when you outgrow the keyless budget. */
  apiKey?: string;
  /** Default https://api.veezee.io. */
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  /** Per-attempt request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** User-Agent on every request. Default "veezee-sdk/<version>"; the CLI sets
   * "veezee-cli/<version>". Browsers drop the header silently (forbidden name). */
  userAgent?: string;
}

interface RequestOptions {
  query?: Record<string, unknown>;
  body?: unknown;
  /** Send Authorization: Bearer <apiKey> when a key is set. Default true. */
  auth?: boolean;
  /** Generate and reuse an Idempotency-Key header across retries. Default false. */
  idempotent?: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffDelayMs(attempt: number): number {
  return Math.min(250 * 2 ** attempt, 4_000);
}

async function parseErrorShape(res: Response): Promise<VeezeeErrorShape> {
  try {
    const body = (await res.json()) as Partial<VeezeeErrorShape>;
    if (body && typeof body.code === "string" && typeof body.message === "string") {
      return {
        code: body.code as VeezeeErrorShape["code"],
        message: body.message,
        param: body.param,
        doc_url: body.doc_url ?? "https://veezee.io/docs/errors",
        is_retriable: body.is_retriable ?? RETRIABLE_STATUSES.has(res.status),
        retry_after_seconds: body.retry_after_seconds,
        valid_values: body.valid_values,
        claim_url: body.claim_url,
        upgrade_url: body.upgrade_url,
        credits_required: body.credits_required,
        offer: body.offer,
      };
    }
  } catch {
    // fall through to generic shape below
  }
  return {
    code: "INTERNAL",
    message: `Request failed with HTTP ${res.status}.`,
    doc_url: "https://veezee.io/docs/errors",
    is_retriable: RETRIABLE_STATUSES.has(res.status),
  };
}

/** LinkedIn platform namespace: client.linkedin.<method>(...). Chassis tools
 * (resolveUrl, getUsage, checkout) are platform-independent and live at the
 * top level instead; see the binding doctrine in CONTRACT_POLICY.md. */
export interface LinkedInNamespace {
  getProfile(args: GetProfileArgs): Promise<PersonEnvelope>;
  searchPeople(args?: SearchPeopleArgs): Promise<PeopleSearchEnvelope>;
  getCompany(args: GetCompanyArgs): Promise<CompanyEnvelope>;
  getPosts(args: GetPostsArgs): Promise<PostsEnvelope>;
}

export class VeezeeClient {
  apiKey?: string;
  baseUrl: string;
  timeoutMs: number;
  readonly userAgent: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  /** LinkedIn platform namespace: client.linkedin.<method>(...). */
  readonly linkedin: LinkedInNamespace;

  constructor(options: VeezeeClientOptions = {}) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.userAgent = options.userAgent ?? `veezee-sdk/${SDK_VERSION}`;
    const fetchImpl = options.fetch ?? globalThis.fetch;
    if (!fetchImpl) {
      throw new Error("No fetch implementation available. Pass { fetch } explicitly on Node < 18.");
    }
    this.fetchImpl = fetchImpl;
    this.linkedin = {
      getProfile: (args) => this.getProfile(args),
      searchPeople: (args) => this.searchPeople(args),
      getCompany: (args) => this.getCompany(args),
      getPosts: (args) => this.getPosts(args),
    };
  }

  private async request<T>(method: "GET" | "POST", path: string, opts: RequestOptions = {}): Promise<T> {
    const { query, body, auth = true, idempotent = false } = opts;
    const url = new URL(this.baseUrl + path);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === "") continue;
        url.searchParams.set(key, Array.isArray(value) ? value.join(",") : String(value));
      }
    }

    // One idempotency key per logical call, reused across every retry attempt.
    const idempotencyKey = idempotent ? crypto.randomUUID() : undefined;

    let lastError: unknown;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const headers: Record<string, string> = { accept: "application/json", "user-agent": this.userAgent };
      if (auth && this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
      if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
      if (body !== undefined) headers["content-type"] = "application/json";

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url.toString(), {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });

        if (res.ok) {
          if (res.status === 204) return undefined as T;
          return (await res.json()) as T;
        }

        const shape = await parseErrorShape(res);
        const err = new VeezeeError(shape);
        const canRetry = err.is_retriable && attempt < MAX_ATTEMPTS - 1;
        if (!canRetry) throw err;
        lastError = err;
        await sleep(err.retry_after_seconds ? err.retry_after_seconds * 1000 : backoffDelayMs(attempt));
        continue;
      } catch (e) {
        if (e instanceof VeezeeError) throw e;
        // Network error or timeout abort: retry with backoff, same idempotency key.
        lastError = e;
        if (attempt >= MAX_ATTEMPTS - 1) throw e;
        await sleep(backoffDelayMs(attempt));
        continue;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }

  /** GET /v1/resolve-url. Costs 2 credits. Works keyless (small per-IP daily budget). */
  async resolveUrl(args: ResolveUrlArgs): Promise<UrlResolutionEnvelope> {
    return this.request("GET", "/v1/resolve-url", { query: { url: args.url }, idempotent: true });
  }

  /** GET /v1/linkedin/profiles. Costs 4 credits base (+2 per section beyond 2, +2 for
   * realtime). Works keyless (small per-IP daily budget). */
  private async getProfile(args: GetProfileArgs): Promise<PersonEnvelope> {
    return this.request("GET", "/v1/linkedin/profiles", {
      query: {
        identifier: args.identifier,
        sections: args.sections,
        freshness: args.freshness,
        max_credits: args.max_credits,
      },
      idempotent: true,
    });
  }

  /** GET /v1/linkedin/search. Costs 10 credits for the first 10 results, +1 per further 10.
   * Works keyless (small per-IP daily budget; keyless and trial keys cap limit at 10). */
  private async searchPeople(args: SearchPeopleArgs = {}): Promise<PeopleSearchEnvelope> {
    return this.request("GET", "/v1/linkedin/search", {
      query: {
        keywords: args.keywords,
        first_name: args.first_name,
        last_name: args.last_name,
        title: args.title,
        school: args.school,
        current_company: args.current_company,
        past_company: args.past_company,
        limit: args.limit,
        cursor: args.cursor,
        freshness: args.freshness,
        max_credits: args.max_credits,
      },
      idempotent: true,
    });
  }

  /** GET /v1/linkedin/companies. Costs 4 credits. Works keyless (small per-IP daily budget). */
  private async getCompany(args: GetCompanyArgs): Promise<CompanyEnvelope> {
    return this.request("GET", "/v1/linkedin/companies", {
      query: { identifier: args.identifier, freshness: args.freshness, max_credits: args.max_credits },
      idempotent: true,
    });
  }

  /** GET /v1/linkedin/posts. Costs 4 credits per page. Works keyless (small per-IP daily budget). */
  private async getPosts(args: GetPostsArgs): Promise<PostsEnvelope> {
    return this.request("GET", "/v1/linkedin/posts", {
      query: { identifier: args.identifier, cursor: args.cursor, freshness: args.freshness, max_credits: args.max_credits },
      idempotent: true,
    });
  }

  /** GET /v1/usage. Free; exempt from the per-minute rate limit. Requires a key: keyless
   * calls throw UNAUTHORIZED (each keyless response already reports its own cost). */
  async getUsage(): Promise<UsageEnvelope> {
    return this.request("GET", "/v1/usage", {});
  }

  /** POST /v1/checkout. Creates a Stripe Checkout session for a credit pack. Works keyless:
   * with no key, payment mints a fresh account and its key is revealed once at
   * https://veezee.io/purchased; with a key, the purchase credits that account. */
  async checkout(args: CheckoutArgs): Promise<CheckoutResult> {
    return this.request("POST", "/v1/checkout", { body: { pack: args.pack } });
  }
}

export type { Freshness };
