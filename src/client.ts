// Typed fetch wrapper over the Veezee REST API (public/openapi.json).
// Node 20 baseline: uses global fetch, crypto.randomUUID, AbortController.
import { maskKey, resolveApiKey, updateConfig } from "./config.js";
import type {
  CheckoutArgs,
  CheckoutResult,
  CompanyEnvelope,
  CreateKeyResult,
  DeviceCodeResult,
  DeviceTokenResult,
  Freshness,
  GetCompanyArgs,
  GetPostsArgs,
  GetProfileArgs,
  KeysListResult,
  MintKeyResult,
  MintResult,
  OfferV1,
  PeopleSearchEnvelope,
  PersonEnvelope,
  PostsEnvelope,
  RedditGetPostArgs,
  RedditGetSubredditArgs,
  RedditGetSubredditPostsArgs,
  RedditGetUserArgs,
  RedditPostsEnvelope,
  RedditResolveUrlArgs,
  RedditSearchArgs,
  RedditSearchEnvelope,
  RedditThreadEnvelope,
  RedditUserEnvelope,
  ResolveUrlArgs,
  RevokeKeyResult,
  RotateKeyResult,
  SearchPeopleArgs,
  SetBalanceAlertResult,
  SubredditEnvelope,
  UrlResolutionEnvelope,
  UsageEnvelope,
  VeezeeErrorShape,
  XGetProfileArgs,
  XGetTweetArgs,
  XGetTweetsArgs,
  XProfileEnvelope,
  XResolveUrlArgs,
  XSearchArgs,
  XSearchEnvelope,
  XTweetEnvelope,
  XTweetsEnvelope,
} from "./types.js";

const DEFAULT_BASE_URL = "https://api.veezee.io";
// Keep in sync with package.json "version"; the test suite asserts they match.
export const SDK_VERSION = "0.7.0";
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
  mint_url?: string;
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
    this.mint_url = shape.mint_url;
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
      mint_url: this.mint_url,
      upgrade_url: this.upgrade_url,
      credits_required: this.credits_required,
      offer: this.offer,
    };
  }
}

export interface VeezeeClientOptions {
  /** Paid key (vz_live_) from a browser purchase, or a vz_trial_ key. Sent as
   * 'Authorization: Bearer <key>'. Every data call needs a key. When omitted, the client
   * resolves one on first use from VEEZEE_API_KEY or ~/.veezee/config (written by `vz init` /
   * `client.mint()`), so the quickstart works as printed in Node. No key anywhere: call
   * `client.mint()` to mint a free trial key and store it locally. */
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
        mint_url: body.mint_url,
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

/** Reddit platform namespace: client.reddit.<method>(...). */
export interface RedditNamespace {
  search(args: RedditSearchArgs): Promise<RedditSearchEnvelope>;
  getSubreddit(args: RedditGetSubredditArgs): Promise<SubredditEnvelope>;
  getSubredditPosts(args: RedditGetSubredditPostsArgs): Promise<RedditPostsEnvelope>;
  getUser(args: RedditGetUserArgs): Promise<RedditUserEnvelope>;
  getPost(args: RedditGetPostArgs): Promise<RedditThreadEnvelope>;
  resolveUrl(args: RedditResolveUrlArgs): Promise<UrlResolutionEnvelope>;
}

/** X (formerly Twitter) platform namespace: client.x.<method>(...). */
export interface XNamespace {
  search(args: XSearchArgs): Promise<XSearchEnvelope>;
  getProfile(args: XGetProfileArgs): Promise<XProfileEnvelope>;
  getTweets(args: XGetTweetsArgs): Promise<XTweetsEnvelope>;
  getTweet(args: XGetTweetArgs): Promise<XTweetEnvelope>;
  resolveUrl(args: XResolveUrlArgs): Promise<UrlResolutionEnvelope>;
}

export class VeezeeClient {
  apiKey?: string;
  baseUrl: string;
  timeoutMs: number;
  readonly userAgent: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  /** LinkedIn platform namespace: client.linkedin.<method>(...). */
  readonly linkedin: LinkedInNamespace;
  /** Reddit platform namespace: client.reddit.<method>(...). */
  readonly reddit: RedditNamespace;
  /** X (formerly Twitter) platform namespace: client.x.<method>(...). */
  readonly x: XNamespace;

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
    this.reddit = {
      search: (args) => this.redditSearch(args),
      getSubreddit: (args) => this.getSubreddit(args),
      getSubredditPosts: (args) => this.getSubredditPosts(args),
      getUser: (args) => this.getUser(args),
      getPost: (args) => this.getPost(args),
      resolveUrl: (args) => this.redditResolveUrl(args),
    };
    this.x = {
      search: (args) => this.xSearch(args),
      getProfile: (args) => this.getXProfile(args),
      getTweets: (args) => this.getTweets(args),
      getTweet: (args) => this.getTweet(args),
      resolveUrl: (args) => this.xResolveUrl(args),
    };
  }

  private async request<T>(method: "GET" | "POST", path: string, opts: RequestOptions = {}): Promise<T> {
    const { query, body, auth = true, idempotent = false } = opts;
    // Quickstart truth: `new VeezeeClient()` after `vz init` (or with
    // VEEZEE_API_KEY set) works without an explicit mint() call. Resolved
    // lazily once; a no-op outside Node (resolveApiKey degrades to null).
    if (auth && !this.apiKey) {
      this.apiKey = (await resolveApiKey(undefined))?.key;
    }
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

  /** GET /v1/linkedin/resolve-url. Costs 2 credits. Free tier: 200 credits per IP per day on a trial key. */
  async resolveUrl(args: ResolveUrlArgs): Promise<UrlResolutionEnvelope> {
    return this.request("GET", "/v1/linkedin/resolve-url", { query: { url: args.url }, idempotent: true });
  }

  /** GET /v1/linkedin/profiles. Costs 4 credits base (+2 per section beyond 2, +2 for
   * realtime). Free tier: 200 credits per IP per day on a trial key. */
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
   * Free tier: 200 credits per IP per day on a trial key; trial keys cap limit at 10. */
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

  /** GET /v1/linkedin/companies. Costs 4 credits. Free tier: 200 credits per IP per day on a trial key. */
  private async getCompany(args: GetCompanyArgs): Promise<CompanyEnvelope> {
    return this.request("GET", "/v1/linkedin/companies", {
      query: { identifier: args.identifier, freshness: args.freshness, max_credits: args.max_credits },
      idempotent: true,
    });
  }

  /** GET /v1/linkedin/posts. Costs 4 credits per page. Free tier: 200 credits per IP per day on a trial key. */
  private async getPosts(args: GetPostsArgs): Promise<PostsEnvelope> {
    return this.request("GET", "/v1/linkedin/posts", {
      query: { identifier: args.identifier, cursor: args.cursor, freshness: args.freshness, max_credits: args.max_credits },
      idempotent: true,
    });
  }

  /** GET /v1/reddit/search. Costs 6 credits per page. Free tier: 200 credits per IP per day on a trial key. */
  private async redditSearch(args: RedditSearchArgs): Promise<RedditSearchEnvelope> {
    return this.request("GET", "/v1/reddit/search", {
      query: {
        query: args.query,
        type: args.type,
        sort: args.sort,
        range: args.range,
        cursor: args.cursor,
        freshness: args.freshness,
        max_credits: args.max_credits,
      },
      idempotent: true,
    });
  }

  /** GET /v1/reddit/subreddits. Costs 4 credits base (+2 with include_settings). Free tier: 200 credits per IP per day on a trial key. */
  private async getSubreddit(args: RedditGetSubredditArgs): Promise<SubredditEnvelope> {
    return this.request("GET", "/v1/reddit/subreddits", {
      query: {
        subreddit_name: args.subreddit_name,
        include_settings: args.include_settings,
        freshness: args.freshness,
        max_credits: args.max_credits,
      },
      idempotent: true,
    });
  }

  /** GET /v1/reddit/subreddit-posts. Costs 4 credits per page. Free tier: 200 credits per IP per day on a trial key. */
  private async getSubredditPosts(args: RedditGetSubredditPostsArgs): Promise<RedditPostsEnvelope> {
    return this.request("GET", "/v1/reddit/subreddit-posts", {
      query: {
        subreddit_name: args.subreddit_name,
        sort: args.sort,
        range: args.range,
        include_promoted: args.include_promoted,
        cursor: args.cursor,
        freshness: args.freshness,
        max_credits: args.max_credits,
      },
      idempotent: true,
    });
  }

  /** GET /v1/reddit/users. Costs 4 credits base, +2 per extra section (max 2). Free tier: 200 credits per IP per day on a trial key. */
  private async getUser(args: RedditGetUserArgs): Promise<RedditUserEnvelope> {
    return this.request("GET", "/v1/reddit/users", {
      query: {
        username: args.username,
        sections: args.sections,
        freshness: args.freshness,
        max_credits: args.max_credits,
      },
      idempotent: true,
    });
  }

  /** GET /v1/reddit/posts. Costs 4 credits for up to 10 ids, +1 per further 10 ids;
   * +4 credits for detail 'full' (one id only). Free tier: 200 credits per IP per day on a trial key. */
  private async getPost(args: RedditGetPostArgs): Promise<RedditThreadEnvelope> {
    return this.request("GET", "/v1/reddit/posts", {
      query: {
        post_ids: args.post_ids,
        detail: args.detail,
        comment_id: args.comment_id,
        sort: args.sort,
        cursor: args.cursor,
        freshness: args.freshness,
        max_credits: args.max_credits,
      },
      idempotent: true,
    });
  }

  /** GET /v1/reddit/resolve-url. Costs 2 credits. Free tier: 200 credits per IP per day on a trial key. */
  private async redditResolveUrl(args: RedditResolveUrlArgs): Promise<UrlResolutionEnvelope> {
    return this.request("GET", "/v1/reddit/resolve-url", { query: { url: args.url }, idempotent: true });
  }

  /** GET /v1/x/search. Costs 6 credits per page. Free tier: 200 credits per IP per day on a trial key. */
  private async xSearch(args: XSearchArgs): Promise<XSearchEnvelope> {
    return this.request("GET", "/v1/x/search", {
      query: { query: args.query, type: args.type, cursor: args.cursor, freshness: args.freshness, max_credits: args.max_credits },
      idempotent: true,
    });
  }

  /** GET /v1/x/profiles. Costs 4 credits. Free tier: 200 credits per IP per day on a trial key. */
  private async getXProfile(args: XGetProfileArgs): Promise<XProfileEnvelope> {
    return this.request("GET", "/v1/x/profiles", {
      query: { identifier: args.identifier, by: args.by, freshness: args.freshness, max_credits: args.max_credits },
      idempotent: true,
    });
  }

  /** GET /v1/x/tweets. Costs 4 credits per page. Free tier: 200 credits per IP per day on a trial key. */
  private async getTweets(args: XGetTweetsArgs): Promise<XTweetsEnvelope> {
    return this.request("GET", "/v1/x/tweets", {
      query: {
        identifier: args.identifier,
        mode: args.mode,
        include_retweets: args.include_retweets,
        cursor: args.cursor,
        freshness: args.freshness,
        max_credits: args.max_credits,
      },
      idempotent: true,
    });
  }

  /** GET /v1/x/tweet. Costs 4 credits. Free tier: 200 credits per IP per day on a trial key. */
  private async getTweet(args: XGetTweetArgs): Promise<XTweetEnvelope> {
    return this.request("GET", "/v1/x/tweet", {
      query: { tweet_id: args.tweet_id, freshness: args.freshness, max_credits: args.max_credits },
      idempotent: true,
    });
  }

  /** GET /v1/x/resolve-url. Costs 2 credits. Free tier: 200 credits per IP per day on a trial key. */
  private async xResolveUrl(args: XResolveUrlArgs): Promise<UrlResolutionEnvelope> {
    return this.request("GET", "/v1/x/resolve-url", { query: { url: args.url }, idempotent: true });
  }

  /** GET /v1/usage. Free; exempt from the per-minute rate limit; works on every key, trial
   * included. Check the budget first. A call with no key throws KEY_REQUIRED (run `vz init`
   * or call mint()). */
  async getUsage(): Promise<UsageEnvelope> {
    return this.request("GET", "/v1/usage", {});
  }

  /** POST /v1/checkout. Creates a Stripe Checkout session for a credit pack. Works without a
   * key: with no key, payment mints a fresh account and its key is revealed once at
   * https://veezee.io/purchased; with a key, the purchase credits that same key's account. */
  async checkout(args: CheckoutArgs): Promise<CheckoutResult> {
    return this.request("POST", "/v1/checkout", { body: { pack: args.pack } });
  }

  /** POST /v1/keys/mint. No auth, no body. Mints a free zero-allowance trial key: the free tier
   * is a per-IP-per-day allowance, not a balance on the key. Does not persist the key or touch
   * this.apiKey; callers decide what to do with the result. Prefer `mint()`, which does both and
   * only mints when no key is already resolvable. */
  async mintKey(): Promise<MintKeyResult> {
    return this.request("POST", "/v1/keys/mint", { auth: false });
  }

  /** Ensures this client has a usable key: reuses one already resolvable (this.apiKey, then
   * VEEZEE_API_KEY, then ~/.veezee/config), or mints a free trial key and persists it there.
   * Sets this.apiKey either way. Never returns or logs the raw key, only key_hint. This is the
   * library equivalent of `vz init`. */
  async mint(): Promise<MintResult> {
    const existing = await resolveApiKey(this.apiKey);
    if (existing) {
      this.apiKey = existing.key;
      return { key_hint: existing.key_hint ?? maskKey(existing.key), created: false, source: existing.source };
    }

    const minted = await this.mintKey();
    this.apiKey = minted.key;
    const persisted = await updateConfig({
      key: minted.key,
      key_hint: minted.key_hint,
      account_id: minted.account_id,
      upgrade_url: minted.upgrade_url,
    });
    const result: MintResult = {
      key_hint: minted.key_hint,
      account_id: minted.account_id,
      upgrade_url: minted.upgrade_url,
      created: true,
      source: "minted",
    };
    if (!persisted) {
      result.warning =
        "Could not write ~/.veezee/config in this runtime; the key is held in memory only for this client instance and is lost when it is discarded.";
    }
    return result;
  }

  /** GET /v1/keys. Lists this account's keys (metadata only, never secrets). Requires a
   * management token (vzm_...) as apiKey. */
  async listKeys(args: { account_id?: string } = {}): Promise<KeysListResult> {
    return this.request("GET", "/v1/keys", { query: { account_id: args.account_id } });
  }

  /** POST /v1/keys. Creates a new named key on this account; api_key is shown once in the
   * response, so store it immediately. Requires a management token as apiKey. */
  async createKey(args: { label?: string; account_id?: string } = {}): Promise<CreateKeyResult> {
    return this.request("POST", "/v1/keys", { body: { label: args.label, account_id: args.account_id } });
  }

  /** POST /v1/keys/revoke. Immediately disables a key; requests using it fail auth from then on.
   * Requires a management token as apiKey. */
  async revokeKey(args: { key_id: string; account_id?: string }): Promise<RevokeKeyResult> {
    return this.request("POST", "/v1/keys/revoke", { body: { key_id: args.key_id, account_id: args.account_id } });
  }

  /** POST /v1/keys/rotate. Issues a new secret for an existing key id; the old secret stops
   * working immediately. api_key is shown once, so store it immediately. Requires a management
   * token as apiKey. */
  async rotateKey(args: { key_id: string; account_id?: string }): Promise<RotateKeyResult> {
    return this.request("POST", "/v1/keys/rotate", { body: { key_id: args.key_id, account_id: args.account_id } });
  }

  /** POST /v1/alert. Sets or clears the low-balance email alert threshold; pass threshold: null
   * to turn it off. Requires a management token as apiKey. */
  async setBalanceAlert(args: { threshold: number | null; account_id?: string }): Promise<SetBalanceAlertResult> {
    return this.request("POST", "/v1/alert", { body: { threshold: args.threshold, account_id: args.account_id } });
  }

  /** POST /v1/device/code. No auth, no body. Starts a device-code login: show user_code and
   * verification_uri to the human, then poll with pollDeviceToken(). */
  async createDeviceCode(): Promise<DeviceCodeResult> {
    return this.request("POST", "/v1/device/code", { auth: false });
  }

  /** POST /v1/device/token. No auth. Poll with the device_code from createDeviceCode() until
   * status is "complete"; an expired, consumed, or unknown code throws VeezeeError UNAUTHORIZED. */
  async pollDeviceToken(args: { device_code: string }): Promise<DeviceTokenResult> {
    return this.request("POST", "/v1/device/token", { auth: false, body: { device_code: args.device_code } });
  }
}

export type { Freshness };
