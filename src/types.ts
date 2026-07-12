// Hand-written types mirroring public/openapi.json (Veezee API v2, the
// multi-platform envelope: keyless-first auth, /v1/linkedin/* routes).
// Field names, nullability, and envelope shape are copied 1:1 from the
// frozen contract (component schemas). Keep in sync with the OpenAPI file;
// do not import from the server repo (the SDK is standalone).

// --- tool / operation names ---

export const TOOL_NAMES = [
  "resolve_url",
  "get_profile",
  "search_people",
  "get_company",
  "get_posts",
  "get_usage",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

// --- errors ---

export const ERROR_CODES = [
  "INVALID_INPUT",
  "NOT_FOUND",
  "UNAUTHORIZED",
  "NOT_ENTITLED",
  "INSUFFICIENT_CREDITS",
  "QUOTE_EXCEEDS_MAX_CREDITS",
  "IDEMPOTENCY_KEY_REQUIRED",
  "IDEMPOTENCY_KEY_REUSED",
  "CONCURRENCY_LIMIT",
  "RATE_LIMITED",
  "TRIAL_CAP_EXCEEDED",
  "BUDGET_EXHAUSTED",
  "UPSTREAM_UNAVAILABLE",
  "PAYLOAD_TOO_LARGE",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** RFC 9457 problem+json body, as returned by the API on any non-2xx response. */
export interface VeezeeErrorShape {
  code: ErrorCode;
  /** Written as a corrective next-turn instruction, not a log line. */
  message: string;
  param?: string;
  doc_url: string;
  is_retriable: boolean;
  retry_after_seconds?: number;
  valid_values?: string[];
  claim_url?: string;
  /** Present when a payment can fix this error; give this link to your human. */
  upgrade_url?: string;
  /** Credits the failed call needs; set when a reserve fails on balance. */
  credits_required?: number;
  /** Machine-readable purchase offer; travels with upgrade_url. */
  offer?: OfferV1;
}

/** Machine-readable purchase offer attached to payment-fixable errors. */
export interface OfferV1 {
  offer_version: 1;
  reason: ErrorCode;
  currency: "usd";
  /** Which pack to lead with. */
  recommended?: "flex" | "production";
  packs: Array<{
    pack: "flex" | "production";
    mode: "payment" | "subscription";
    price_usd_cents: number;
    credits?: number;
    credits_per_month?: number;
    /** Short label for when this pack fits. */
    when?: string;
  }>;
  rails: Array<"stripe_checkout">;
  /** Same account-bound capability as upgrade_url. */
  checkout_url: string;
  /** How to resume the failed call after paying; truthful per code. */
  resume: string;
  refund_policy: string;
}

// --- input args (one per tool with parameters) ---

export type Freshness = "recent" | "realtime";
export type ProfileSection = "about" | "experience" | "education" | "skills";

export interface ResolveUrlArgs {
  /** A LinkedIn URL, e.g. https://www.linkedin.com/in/williamhgates or .../company/microsoft. */
  url: string;
}

export interface GetProfileArgs {
  /** Profile URL, slug (after /in/), or urn:li:fsd_profile URN. */
  identifier: string;
  /** Extra profile sections. First 2 are included in the base price. Max 4. */
  sections?: ProfileSection[];
  freshness?: Freshness;
  /** Spend ceiling for this one call; rejected (uncharged) if the quote exceeds it. */
  max_credits?: number;
}

export interface SearchPeopleArgs {
  /** Free-text query: a name, a title, or both. */
  keywords?: string;
  first_name?: string;
  last_name?: string;
  /** Current job title filter. */
  title?: string;
  school?: string;
  /** Company name, slug, numeric id, or urn:li:fsd_company URN. */
  current_company?: string;
  /** Same accepted forms as current_company. */
  past_company?: string;
  /** How many results to return. 1-30 (keyless and trial keys max 10). Default 10. */
  limit?: number;
  /** Cursor from a previous page. */
  cursor?: string;
  freshness?: Freshness;
  max_credits?: number;
}

export interface GetCompanyArgs {
  /** Company URL, slug (after /company/), or website domain (e.g. 'microsoft.com'). */
  identifier: string;
  freshness?: Freshness;
  max_credits?: number;
}

export interface GetPostsArgs {
  /** Person or company URL, slug, URN, or company website domain. */
  identifier: string;
  /** Cursor from a previous page for older posts. */
  cursor?: string;
  freshness?: Freshness;
  max_credits?: number;
}

export interface CheckoutArgs {
  pack: "flex" | "production";
}

// --- shared envelope fragments ---

export interface FreshnessBlock {
  /** When the data was fetched from the source. ISO 8601. */
  source_retrieved_at: string | null;
  served_at: string;
  cache_age_seconds: number | null;
  freshness_requested: Freshness;
  freshness_served: Freshness | "stale";
}

export interface UsageBlock {
  receipt_id: string | null;
  credits_quoted: number;
  credits_charged: number;
  balance_remaining: number | null;
  /** Present on keyless calls: what budget the call drew from and how to get a key with its own balance. */
  keyless_hint?: string;
}

export interface Location {
  /** Human-readable place, e.g. 'Seattle, Washington'. */
  name: string | null;
  /** ISO 3166-1 alpha-2 when known. */
  country_code: string | null;
}

interface EnvelopeBase<Entity extends string, Common, PlatformFields> {
  entity: Entity;
  platform: "linkedin";
  canonical_url: string | null;
  data_as_of: string | null;
  schema_version: "2";
  common: Common;
  platform_fields: PlatformFields;
  freshness: FreshnessBlock | null;
  usage: UsageBlock;
}

// --- person ---

export interface MonthYear {
  month: number | null;
  year: number | null;
}

export interface CurrentPosition {
  company_name: string | null;
  /** LinkedIn company slug. */
  company_handle: string | null;
  company_url: string | null;
  company_urn: string | null;
  start_year: number | null;
}

export interface ExperienceEntry {
  company: { name: string | null; handle: string | null; url: string | null };
  positions: Array<{
    role: string | null;
    location: string | null;
    is_current: boolean | null;
    start_date: MonthYear | null;
    end_date: MonthYear | null;
  }>;
}

export interface EducationEntry {
  institution: string | null;
  institution_url: string | null;
  degree: string | null;
  start_year: number | null;
  end_year: number | null;
}

export interface Skill {
  name: string;
  endorsement_count: number | null;
}

export interface PersonCommon {
  full_name: string;
  first_name: string | null;
  last_name: string | null;
  headline: string | null;
  location: Location | null;
  /** Only present when the 'about' section was requested. */
  about: string | null;
  current_position: CurrentPosition | null;
  /** Only present when the 'experience' section was requested. */
  experience: ExperienceEntry[] | null;
  /** Only present when the 'education' section was requested. */
  education: EducationEntry[] | null;
  /** Only present when the 'skills' section was requested. */
  skills: Skill[] | null;
  followers: number | null;
  connections: number | null;
  is_verified: boolean | null;
  image_url: string | null;
  /** Canonical LinkedIn profile URL. */
  url: string;
}

export interface PersonPlatformFields {
  /** Stable LinkedIn URN (urn:li:fsd_profile:...). Use this for repeat lookups. */
  urn: string;
  /** Profile slug after /in/. */
  public_identifier: string | null;
  is_influencer: boolean | null;
  is_creator: boolean | null;
  is_hiring: boolean | null;
  has_premium: boolean | null;
  open_to_messages: boolean | null;
  pronoun: string | null;
}

export type PersonEnvelope = EnvelopeBase<"person", PersonCommon, PersonPlatformFields>;

// --- people search ---

export interface PersonSummary {
  name: string;
  position: string | null;
  location: string | null;
  followers: number | null;
  is_verified: boolean | null;
  image_url: string | null;
  url: string | null;
  urn: string;
  public_identifier: string | null;
  /** True when the profile is private: it exists but get_profile cannot dereference it. Do not retry. */
  is_anonymous: boolean;
}

export interface PeopleSearchCommon {
  results: PersonSummary[];
  /** Pass back to fetch the next page. Null when exhausted. */
  cursor: string | null;
  /** Ready-to-GET REST URL for the next page. */
  next_url: string | null;
  total_matches: number | null;
  returned_count: number;
  /** Present when total_matches far exceeds returned results; says which filter to add. */
  truncation_hint: string | null;
}

export type PeopleSearchEnvelope = EnvelopeBase<"people_search", PeopleSearchCommon, Record<string, never>>;

// --- company ---

export interface CompanyCommon {
  name: string;
  description: string | null;
  website_url: string | null;
  industry: string[];
  employee_count: number | null;
  employee_count_range: string | null;
  followers: number | null;
  founded_year: number | null;
  specialities: string[];
  headquarters: Location | null;
  logo_url: string | null;
  /** Canonical LinkedIn company URL. */
  url: string;
}

export interface CompanyPlatformFields {
  /** Stable LinkedIn URN (urn:li:fsd_company:...). */
  urn: string;
  /** Numeric company id; accepted by search filters. */
  linkedin_id: number | null;
  public_identifier: string | null;
  organization_type: string | null;
  stock_symbol: string | null;
  is_verified: boolean | null;
}

export type CompanyEnvelope = EnvelopeBase<"company", CompanyCommon, CompanyPlatformFields>;

// --- posts ---

export interface Post {
  urn: string;
  url: string | null;
  text: string | null;
  /** ISO 8601. */
  created_at: string | null;
  author: { name: string | null; url: string | null; urn: string | null } | null;
  likes: number | null;
  comments_count: number | null;
  shares: number | null;
  is_repost: boolean | null;
}

export interface PostsCommon {
  results: Post[];
  cursor: string | null;
  next_url: string | null;
  returned_count: number;
  /** What kind of entity the posts belong to. */
  author_type: "person" | "company";
}

export type PostsEnvelope = EnvelopeBase<"posts", PostsCommon, Record<string, never>>;

// --- resolve_url ---

export interface UrlResolutionCommon {
  input_url: string;
  type: "person" | "company" | "post";
  /** Stable URN when resolvable. */
  id: string | null;
  /** Slug (after /in/ or /company/) when present in the URL. */
  handle: string | null;
  canonical_url: string | null;
}

export type UrlResolutionEnvelope = EnvelopeBase<"url_resolution", UrlResolutionCommon, Record<string, never>>;

// --- usage ---

export interface ReceiptSummary {
  receipt_id: string;
  tool: string;
  credits_charged: number;
  created_at: string;
}

export interface UsageCommon {
  plan: "trial" | "payg" | "flex" | "production";
  /** Platforms this account's key may call. Grants are explicit; write to hello@veezee.io to enable more. */
  platforms: string[];
  balance_remaining: number;
  realtime_ops_used: number;
  /** Null means unlimited (paid plans). */
  realtime_ops_limit: number | null;
  concurrent_limit: number;
  /** Up to the last 10 charges. */
  recent_receipts: ReceiptSummary[];
  /** Present on trial accounts: open to attach an email so the account can be recovered if the key is lost. */
  claim_url: string | null;
  /** Give this link to your human to add credits or upgrade; purchases credit THIS account with no login. */
  upgrade_url: string;
  /** Give this link to your human to change or cancel a paid plan in the Stripe billing portal. Valid at least 24 hours; call get_usage again for a fresh one. */
  manage_url: string;
}

export type UsageEnvelope = EnvelopeBase<"usage", UsageCommon, Record<string, never>>;

// --- checkout (billing convenience route, live but not yet in openapi.json) ---

export interface CheckoutResult {
  checkout_url: string;
}
