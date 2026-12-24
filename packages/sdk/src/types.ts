// Wire types from docs/architecture/01-api-contract.md. Keep in lockstep with the gateway.

/** Per-call sandbox options (`EvalRequest.options`). */
export interface SandboxEvalOptions {
  /**
   * Fuel: guest steps, function calls and work inside built-ins. Cloud: default and maximum
   * are the plan's. Local mode: default 25,000,000.
   */
  fuel?: number;
  /** Memory cage in kilobytes; every object, array and string counts. Cloud: default and maximum are the plan's. Local mode: default 8,192. */
  memoryKb?: number;
  /**
   * Wall-clock limit of the run in milliseconds (runtime 0.14.3). Cloud: default and maximum are
   * the plan's (Free 10,000, Pro 30,000, Scale 60,000). Not the client's `timeoutMs`, which
   * bounds the whole request.
   */
  timeoutMs?: number;
  /** Allowed egress hosts (`host` or `host:port`). Default [] (deny all). */
  allowNet?: string[];
  /** Secrets blocked across raw, Base64 and Base64URL egress. */
  auditEgress?: string[];
  /**
   * Names of the account's secrets to bind for this run, at most 16 (Slice Cloud, gateway
   * 0.8.25). Each is `process.env.NAME` in the code and is sent only to the secret's own hosts,
   * which must also be in `allowNet`; in `egress` mode the code holds a stand-in. Needs a console
   * key with `secrets:use`, or `secrets:use:<NAME>` for each name (full access has both). A name
   * the key may not use is `forbidden`, one the account lacks is `secret_missing`; neither is
   * charged. Local mode throws `unsupported`: run `slice run --secret=NAME@host` instead.
   */
  secrets?: string[];
  /** Seeds the PRNG and virtual clock. */
  deterministicSeed?: number;
  /** Allow guest Slice.checkpoint() / Slice.restore() (at most 1,024 per run). Default true. */
  checkpoints?: boolean;
  /**
   * Files the code writes under `/artifacts` come back in `result.artifacts` (runtime 0.15,
   * gateway 0.7.0). `true` (default) also keeps them on Slice Cloud when the key belongs to a
   * console account (1, 7 or 30 days by plan); `"inline"` returns them without keeping;
   * `"store"` must keep them (403 or 503 otherwise); `false` or `"none"` leaves `/artifacts`
   * unavailable, so writes there are refused like any other path. Local mode: `true` or `false`.
   */
  artifacts?: boolean | "inline" | "store" | "none";
}

/** One file the run wrote under `/artifacts`. */
export interface Artifact {
  /** Path relative to `/artifacts`, with forward slashes, e.g. `charts/revenue.png`. */
  name: string;
  /** Size in bytes. */
  size: number;
  /** Sniffed from the bytes (extension as a hint); `application/octet-stream` when unknown. */
  contentType: string;
  /** SHA-256 of the bytes, lowercase hex. */
  sha256: string;
  /** The bytes, Base64. */
  data: string;
  /** Kept on Slice Cloud (gateway 0.8.0): the artifact id, `art_` plus 32 hex. */
  id?: string;
  /** Kept: a signed download link, valid until `urlExpiresAt` (15 minutes). */
  url?: string;
  urlExpiresAt?: string;
  /** Kept: when the file is deleted. */
  expiresAt?: string;
}

/** A kept artifact as listed by `slice.artifacts` (no bytes; fetch them with `download`). */
export interface KeptArtifact {
  id: string;
  /** The request id of the run that wrote it (`requestId` of the call). */
  runId: string;
  /** `eval`, `fn:<name>` or `mcp:<server id>`. */
  source: string;
  name: string;
  size: number;
  contentType: string;
  sha256: string;
  createdAt: string;
  expiresAt: string;
  /** Signed download link, valid until `urlExpiresAt` (15 minutes). */
  url: string;
  urlExpiresAt: string;
}

/** One page of `slice.artifacts.list()`. */
export interface KeptArtifactPage {
  artifacts: KeptArtifact[];
  /** Pass as `before` for the next page; `null` on the last one. */
  nextBefore: string | null;
}

/** A file a logged run kept, as its run log row lists it. */
export interface RunArtifact {
  id: string;
  name: string;
  contentType: string;
  size: number;
  expiresAt: string;
}

/** One row of a function's run log (gateway 0.8.3). */
export interface FunctionRun {
  at: string;
  /** The `requestId` of the call. */
  runId: string;
  version: number;
  /** `http`, `console`, `schedule`, `mcp:<server id>` or `script:<server id>`. */
  via: string;
  /** The calling key's name, `console` or `schedule`. */
  key: string;
  ok: boolean;
  /** True when a sandbox limit stopped the run. */
  stopped: boolean;
  ms: number;
  vmMs: number;
  fuel: number;
  memKb: number;
  /** First 1,000 characters of the error. */
  error: string | null;
  /** First 4 KB of the input, only when the function logs inputs. */
  input: unknown;
  artifacts: RunArtifact[];
}

/** One page of `slice.functions.runs()`. */
export interface FunctionRunPage {
  runs: FunctionRun[];
  /** Pass as `before` for the next page; `null` on the last one. */
  next: string | null;
  retentionDays: number;
  logInputs: boolean;
}

/** Why a file under `/artifacts` was not returned. */
export type ArtifactSkipReason = "symlink" | "tooLarge" | "overTotal" | "tooMany" | "pathTooLong" | "auditedSecret";

export interface SkippedArtifact {
  path: string;
  reason: ArtifactSkipReason;
}

export interface SandboxTelemetry {
  /** SliceIsolate::spawn wall time. */
  coldBootUs: number;
  /** .cas archive mmap + index time (0 when no casDigest). */
  casMmapUs: number;
  /** Bytecode execution wall time. */
  vmExecUs: number;
  /** Mean checkpoint restore time (0 when no rollbacks happened). */
  rollbackUs: number;
  /** Full server-side handling time, parse to serialize. */
  totalUs: number;
  /** Deterministic instruction fuel used. */
  fuelConsumed: number;
  /**
   * Part of `fuelConsumed` used by nested `Slice.evalSandbox` children (runtime 0.15.4; cloud
   * from gateway 0.8.6). A run that runs out of fuel after children names it in `violation`.
   */
  childFuelUsed?: number;
  /** Peak caged heap usage. */
  peakMemoryKb: number;
  /** e.g. "pkey_02", or "none" on hosts without Intel MPK. */
  mpkDomain: string;
  /** Checkpoints taken during the run. */
  checkpoints: number;
  /** Restores performed during the run. */
  rollbacks: number;
}

export interface SandboxResult {
  ok: boolean;
  stdout: string[];
  /** Return value parsed as JSON when possible, else the raw string. */
  result: unknown;
  /** e.g. "EgressDlpViolation: ..." when the sandbox trapped. */
  violation: string | null;
  /** Set when the guest called process.exit(n) or set process.exitCode; non-zero means ok is false. */
  exitCode?: number;
  telemetry: SandboxTelemetry;
  /** The fuel, memory and time the run got after defaults and plan caps (cloud, gateway 0.6.0). */
  limits?: {
    fuel: number;
    memoryKb: number;
    timeoutMs: number;
    /**
     * Caps on the files under `/artifacts` (cloud, gateway 0.8.5). From runtime 0.15.4 they apply
     * when a file is written: a write past a cap throws a catchable `ENOSPC` and is listed in
     * `deniedCapabilities`. Absent when `artifacts` is `false`.
     */
    artifacts?: { maxFiles: number; maxFileBytes: number; maxTotalBytes: number };
  };
  /**
   * Requested limits that were above the plan and were reduced, as asked, e.g. `{ memoryKb: 131072 }`
   * on Free (cloud, gateway 0.6.3). Absent when nothing was reduced; `limits` holds what the run got.
   */
  limitsCapped?: { fuel?: number; memoryKb?: number; timeoutMs?: number };
  /** Capability attempts the sandbox refused, including ones the code caught (runtime 0.14.3). */
  deniedCapabilities?: string[];
  /** Files written under `/artifacts`, sorted by name; absent when there are none. */
  artifacts?: Artifact[];
  /** Files under `/artifacts` that were not returned (a symlink, an audited secret). */
  skippedArtifacts?: SkippedArtifact[];
  /** Why the files came back inline only and were not kept (for example `quota`). */
  artifactsNotKept?: string;
}

export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "payload_too_large"
  | "rate_limited"
  | "quota_exceeded"
  | "overloaded"
  | "not_found"
  | "internal"
  // Account secrets (management API) and runs of functions bound to them.
  | "conflict"
  | "in_use"
  | "limit"
  | "no_plan"
  | "stale_key"
  | "unknown_secret"
  | "secret_missing"
  | "secrets_unavailable"
  | "secrets_unconfigured";

/** Error body returned by the API for every non-2xx response. */
export interface ApiError {
  error: {
    code: ApiErrorCode;
    message: string;
  };
}

/** An account secret as listed. The value is write-only: no call returns it. */
export interface Secret {
  /** The variable the code reads as `process.env.NAME`. */
  name: string;
  /** The exact hosts the value may be sent to (1 to 5). */
  hosts: string[];
  /** `egress`: the code sees a stand-in and the value is put in only on requests to `hosts`. `code`: the code reads the value. */
  mode: "egress" | "code";
  createdAt: string;
  updatedAt: string;
  /** Last run that used it (null when never used). */
  lastUsedAt: string | null;
  /** Functions bound to it. */
  usedBy: string[];
}

/** `slice.secrets.list()`. */
export interface SecretList {
  secrets: Secret[];
  /** The plan's limit on secrets. */
  limit: number;
  /** False when secrets are not available to the account. */
  enabled: boolean;
}

/** `slice.secrets.set()` input. A new secret needs `value` and `hosts`; a change keeps what it leaves out. */
export interface SecretInput {
  /** The value, at most 4096 bytes as UTF-8. Sealed on this machine before it is sent. */
  value?: string;
  hosts?: string[];
  mode?: "egress" | "code";
}

/** `slice.secrets.set()` result. */
export interface SecretSetResult {
  secret: Secret;
  /** True when the secret was new. */
  created: boolean;
}

/**
 * The second argument a deployed function receives: `export default async (input, ctx: FunctionContext) => ...`.
 * `schedule` is set only on runs a schedule started (gateway 0.8.26).
 */
export interface FunctionContext {
  /** The function's name. */
  function: string;
  /** The version that is running. */
  version: number;
  /** The run's id, as in the run log and `X-Slice-Request-Id`. */
  requestId: string;
  /** The schedule that started this run, and its slot (ISO 8601, UTC). Use `at` as an idempotency key. */
  schedule?: { id: string; at: string };
}

/** A function's schedule: a cron in UTC with a fixed input. */
export interface Schedule {
  /** `sch_` and 16 characters. */
  id: string;
  /** The function it runs. */
  function: string;
  /** Five fields in UTC, or `@hourly`, `@daily`, `@weekly`, `@monthly`. */
  cron: string;
  /** The cron in words, for example `every Monday to Friday at 09:00 UTC`. */
  description: string;
  /** The fixed input each run gets (null when none). */
  input: unknown;
  enabled: boolean;
  /** Why it is off: `failures` (it paused itself), `plan` (the plan no longer allows it), or null. */
  pausedReason: "failures" | "plan" | null;
  /** Failed runs in a row that pause it: 0 (never) to 100, default 3. */
  pauseAfter: number;
  /** Failed runs in a row so far. */
  failures: number;
  /** The next three runs (ISO 8601), empty while it is off. */
  next: string[];
  /** The last run: `status` is `ok`, `error`, `stopped` or `skipped:<reason>`. */
  lastRun: { at: string; runId: string | null; status: string; error: string | null } | null;
  createdAt: string;
  updatedAt: string;
}

/** The plan's schedule limits and how many the account has. */
export interface ScheduleLimits {
  schedules: number;
  /** The shortest interval the plan allows between two runs. */
  minIntervalMinutes: number;
  used: number;
}

/** `slice.schedules.list()`. `limits` is set when listing one function's schedules. */
export interface ScheduleList {
  schedules: Schedule[];
  limits?: ScheduleLimits | null;
}

/** `slice.schedules.create()` input; `update()` takes any of these fields. */
export interface ScheduleInput {
  /** At most 100 characters. */
  cron: string;
  /** Any JSON, at most 16 KB. */
  input?: unknown;
  /** Default true. */
  enabled?: boolean;
  /** 0 (never) to 100, default 3. */
  pauseAfter?: number;
}

/** `slice.schedules.preview()`: a cron in words, its next runs and whether the plan allows it. */
export type CronPreview =
  | { valid: false; error: string }
  | {
      valid: true;
      cron: string;
      description: string;
      /** The next three runs (ISO 8601). */
      next: string[];
      /** The shortest gap between two runs (null when it runs once a year or less). */
      shortestIntervalMinutes: number | null;
      /** Whether the account's plan allows this interval. */
      allowed: boolean;
      minIntervalMinutes: number | null;
    };

/** `POST /v1/sandbox/eval` request body. */
export interface EvalRequest {
  code: string;
  casDigest?: string;
  options?: SandboxEvalOptions;
}

/** `POST /v1/cas/upload` response body. */
export interface CasUploadResult {
  casDigest: string;
  bytes: number;
  modules: number;
}

/** One metric from a `Server-Timing` header. `dur` is in milliseconds per the W3C spec. */
export interface ServerTimingEntry {
  name: string;
  dur?: number;
  desc?: string;
}
