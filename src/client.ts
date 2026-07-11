// Typed fetch wrapper over the Veezee REST API (public/openapi.json).
// Node 20 baseline: uses global fetch, crypto.randomUUID, AbortController.
import type {
  CheckoutArgs,
  CheckoutResult,
  ClaimArgs,
  ClaimResult,
  CompanyEnvelope,
  Freshness,
  GetCompanyArgs,
  GetPostsArgs,
  GetProfileArgs,
  PeopleSearchEnvelope,
  PersonEnvelope,
  PostsEnvelope,
  ProvisionEnvelope,
  ResolveUrlArgs,
  SearchPeopleArgs,
  UrlResolutionEnvelope,
  UsageEnvelope,
  VeezeeErrorShape,
} from "./types.js";

const DEFAULT_BASE_URL = "https://api.veezee.io";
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
  provision_hint?: string;
  upgrade_url?: string;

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
    this.provision_hint = shape.provision_hint;
    this.upgrade_url = shape.upgrade_url;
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
      provision_hint: this.provision_hint,
      upgrade_url: this.upgrade_url,
    };
  }
}

export interface VeezeeClientOptions {
  /** API key from provision() or a claimed account. Sent as 'Authorization: Bearer <key>'. */
  apiKey?: string;
  /** Default https://api.veezee.io. */
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  /** Per-attempt request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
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
        provision_hint: body.provision_hint,
        upgrade_url: body.upgrade_url,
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

export class VeezeeClient {
  apiKey?: string;
  baseUrl: string;
  timeoutMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(options: VeezeeClientOptions = {}) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const fetchImpl = options.fetch ?? globalThis.fetch;
    if (!fetchImpl) {
      throw new Error("No fetch implementation available. Pass { fetch } explicitly on Node < 18.");
    }
    this.fetchImpl = fetchImpl;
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
      const headers: Record<string, string> = { accept: "application/json" };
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

  /** POST /v1/provision. No auth required. Stores the returned api_key on this client. */
  async provision(): Promise<ProvisionEnvelope> {
    const envelope = await this.request<ProvisionEnvelope>("POST", "/v1/provision", { auth: false });
    this.apiKey = envelope.common.api_key;
    return envelope;
  }

  /** GET /v1/resolve. Costs 2 credits. */
  async resolveUrl(args: ResolveUrlArgs): Promise<UrlResolutionEnvelope> {
    return this.request("GET", "/v1/resolve", { query: { url: args.url }, idempotent: true });
  }

  /** GET /v1/profiles. Costs 4 credits base (+2 per section beyond 2, +2 for realtime). */
  async getProfile(args: GetProfileArgs): Promise<PersonEnvelope> {
    return this.request("GET", "/v1/profiles", {
      query: {
        identifier: args.identifier,
        sections: args.sections,
        freshness: args.freshness,
        max_credits: args.max_credits,
      },
      idempotent: true,
    });
  }

  /** GET /v1/people. Costs 10 credits for the first 10 results, +1 per further 10. */
  async searchPeople(args: SearchPeopleArgs = {}): Promise<PeopleSearchEnvelope> {
    return this.request("GET", "/v1/people", {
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

  /** GET /v1/companies. Costs 4 credits. */
  async getCompany(args: GetCompanyArgs): Promise<CompanyEnvelope> {
    return this.request("GET", "/v1/companies", {
      query: { identifier: args.identifier, freshness: args.freshness, max_credits: args.max_credits },
      idempotent: true,
    });
  }

  /** GET /v1/posts. Costs 4 credits per page. */
  async getPosts(args: GetPostsArgs): Promise<PostsEnvelope> {
    return this.request("GET", "/v1/posts", {
      query: { identifier: args.identifier, cursor: args.cursor, freshness: args.freshness, max_credits: args.max_credits },
      idempotent: true,
    });
  }

  /** GET /v1/usage. Free; exempt from the per-minute rate limit. */
  async getUsage(): Promise<UsageEnvelope> {
    return this.request("GET", "/v1/usage", {});
  }

  /** POST /v1/checkout. Creates a Stripe Checkout session for a credit pack. */
  async checkout(args: CheckoutArgs): Promise<CheckoutResult> {
    return this.request("POST", "/v1/checkout", { body: { pack: args.pack } });
  }

  /** POST /v1/claim. Attaches an email to a trial account via its single-use claim token. */
  async claim(args: ClaimArgs): Promise<ClaimResult> {
    return this.request("POST", "/v1/claim", { body: { token: args.token, email: args.email }, auth: false });
  }
}

export type { Freshness };
