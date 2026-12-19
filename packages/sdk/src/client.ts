import { SliceApiError } from "./errors.js";
import { LocalBackend } from "./local.js";
import { DEFAULT_BASE_URL, RemoteBackend } from "./remote.js";
import type { CasUploadResult, FunctionRunPage, KeptArtifact, KeptArtifactPage, SandboxEvalOptions, SandboxResult, SecretInput, SecretList, SecretSetResult, ServerTimingEntry } from "./types.js";

export interface CreateSliceOptions {
  /** API key for the hosted API. Falls back to `process.env.SLICE_API_KEY`. */
  apiKey?: string;
  /** Hosted API origin. Default `https://api.slicevm.com`. */
  baseUrl?: string;
  /** Force local mode even when an API key is available. */
  local?: boolean;
  /** Local mode: path to the `slice` binary. Default: `SLICE_BINARY_PATH`, then the `@slicevm/cli` resolver. */
  binaryPath?: string;
  /**
   * Local mode: extra flags for `slice mcp`, applied to the whole process,
   * e.g. `["--allow-net=api.example.com", "--audit-egress=sk_live_123"]`.
   */
  localArgs?: string[];
  /** Per-request timeout in milliseconds. Default 30,000. */
  timeoutMs?: number;
}

/** Per-call options: the contract's `SandboxEvalOptions` plus the top-level `casDigest`. */
export interface EvalCallOptions extends SandboxEvalOptions {
  /** 64 hex digest of a bundle uploaded with `uploadCas` (remote mode only). */
  casDigest?: string;
}

/** `SandboxResult` plus transport metadata. */
export interface EvalSandboxResult extends SandboxResult {
  /** `X-Slice-Request-Id` in remote mode; a local sequence id (`local_<n>`) in local mode. */
  requestId: string | null;
  /** Parsed `Server-Timing` header in remote mode; empty in local mode. */
  serverTiming: ServerTimingEntry[];
}

/** `slice.functions.invoke` options. */
export interface InvokeOptions {
  /** As `SandboxEvalOptions.artifacts`. */
  artifacts?: boolean | "inline" | "store" | "none";
}

/** The invoke result: an eval result plus which function and version ran. */
export interface InvokeResult extends EvalSandboxResult {
  function: { name: string; version: number };
}

export interface RunLogQuery {
  /** 1 to 100, default 50. */
  limit?: number;
  /** The `next` value of the previous page. */
  before?: string;
  status?: "all" | "ok" | "failed" | "stopped";
  via?: "all" | "http" | "console" | "mcp" | "script";
}

export interface ArtifactListQuery {
  /** Only this run's files. */
  runId?: string;
  /** The `nextBefore` value of the previous page. */
  before?: string;
  /** 1 to 200, default 50. */
  limit?: number;
}

/** Functions deployed in the console (remote mode, console keys). */
export interface FunctionsApi {
  /** Runs the function's live version. Needs `functions:invoke` or `functions:invoke:<name>`. */
  invoke(name: string, input?: unknown, options?: InvokeOptions): Promise<InvokeResult>;
  /** The function's run log, newest first, kept 30 days. Needs `runs:read`. Not charged. */
  runs(name: string, query?: RunLogQuery): Promise<FunctionRunPage>;
}

/** Kept artifacts on Slice Cloud (remote mode, console keys). None of these is charged. */
export interface ArtifactsApi {
  /** Recent kept artifacts, newest first. Needs `artifacts:read`. */
  list(query?: ArtifactListQuery): Promise<KeptArtifactPage>;
  /** One run's kept artifacts (`runId` is the call's `requestId`). Needs `artifacts:read`. */
  listRun(runId: string): Promise<KeptArtifact[]>;
  /** The bytes of a kept artifact. Needs `artifacts:read`. */
  download(id: string): Promise<Uint8Array>;
  /** Deletes one kept artifact; false when it did not exist. Needs `artifacts:delete`. */
  delete(id: string): Promise<boolean>;
  /** Deletes a run's kept artifacts and returns how many. Needs `artifacts:delete`. */
  deleteRun(runId: string): Promise<number>;
}

/**
 * Account secrets on Slice Cloud (remote mode, console keys). Values are sealed on this machine to
 * the gateway's key before they are sent, and no call returns them. Functions bind secrets by name
 * in their settings; a run then gets `process.env.NAME`.
 */
export interface SecretsApi {
  /** Names, hosts, modes and use. Needs `account:read`. */
  list(): Promise<SecretList>;
  /** Adds a secret or changes one. A new secret needs `value` and `hosts`. Needs `secrets:write`. */
  set(name: string, input: SecretInput): Promise<SecretSetResult>;
  /**
   * Deletes a secret; false when it did not exist. A secret functions use is `409 in_use` unless
   * `force` (their runs then fail with `secret_missing`). Needs `secrets:write`.
   */
  delete(name: string, options?: { force?: boolean }): Promise<boolean>;
}

/** What the remote transport implements beyond eval and CAS. */
export type RemoteApis = FunctionsApi & { artifacts: ArtifactsApi; secrets: SecretsApi };

export interface SliceClient {
  readonly mode: "local" | "remote";
  evalSandbox(code: string, options?: EvalCallOptions): Promise<EvalSandboxResult>;
  /** Uploads a `.cas` bundle produced by `slice pack`. Remote mode only. */
  uploadCas(bytes: Uint8Array | ArrayBuffer): Promise<CasUploadResult>;
  /** Console functions: invoke and run log. Remote mode only. */
  readonly functions: FunctionsApi;
  /** Kept artifacts: list, download, delete. Remote mode only. */
  readonly artifacts: ArtifactsApi;
  /** Account secrets: list, set, delete. Remote mode only. */
  readonly secrets: SecretsApi;
  /** Releases resources (stops the local `slice mcp` process). Safe to call twice. */
  close(): Promise<void>;
}

/** Internal interface implemented by the local and remote transports. */
export interface Backend {
  readonly mode: "local" | "remote";
  evalSandbox(code: string, options?: EvalCallOptions): Promise<EvalSandboxResult>;
  uploadCas(bytes: Uint8Array | ArrayBuffer): Promise<CasUploadResult>;
  /** Remote only: functions, kept artifacts and secrets. Absent in local mode. */
  remote?: RemoteApis;
  close(): Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const MAX_SECRET_BYTES = 4096;

/**
 * Creates a client. Mode selection:
 * 1. `local: true` forces local mode.
 * 2. Otherwise remote when `apiKey` or `SLICE_API_KEY` is set.
 * 3. Otherwise local.
 */
export function createSlice(options: CreateSliceOptions = {}): SliceClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const apiKey = options.apiKey ?? process.env.SLICE_API_KEY;
  const backend: Backend =
    !options.local && apiKey
      ? new RemoteBackend({ apiKey, baseUrl: options.baseUrl ?? DEFAULT_BASE_URL, timeoutMs })
      : new LocalBackend({ binaryPath: options.binaryPath, args: options.localArgs ?? [], timeoutMs });

  let closed = false;
  const ensureOpen = () => {
    if (closed) throw new SliceApiError("unsupported", "client is closed");
  };
  const remote = (what: string) => {
    ensureOpen();
    if (!backend.remote) throw new SliceApiError("unsupported", `${what} needs Slice Cloud (set apiKey or SLICE_API_KEY)`);
    return backend.remote;
  };
  const name = (n: unknown) => {
    if (typeof n !== "string" || !/^[a-z][a-z0-9_-]{0,62}$/.test(n)) throw new SliceApiError("bad_request", `${JSON.stringify(n)} is not a function name`);
    return n;
  };
  const id = (v: unknown, what: string) => {
    if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(v)) throw new SliceApiError("bad_request", `${JSON.stringify(v)} is not ${what}`);
    return v;
  };

  const secretName = (n: unknown) => {
    if (typeof n !== "string" || !SECRET_NAME.test(n)) {
      throw new SliceApiError("bad_request", `${JSON.stringify(n)} is not a secret name (A to Z, digits and _, starting with a letter, at most 64)`);
    }
    return n;
  };
  const secretInput = (input: unknown): SecretInput => {
    if (typeof input !== "object" || input === null) throw new SliceApiError("bad_request", "secrets.set needs { value?, hosts?, mode? }");
    const { value, hosts, mode } = input as Record<string, unknown>;
    if (value !== undefined) {
      if (typeof value !== "string" || value.length === 0) throw new SliceApiError("bad_request", "value must be a non-empty string");
      if (Buffer.byteLength(value, "utf8") > MAX_SECRET_BYTES) throw new SliceApiError("bad_request", `value is over ${MAX_SECRET_BYTES} bytes`);
    }
    if (hosts !== undefined && (!Array.isArray(hosts) || !hosts.every((h) => typeof h === "string"))) {
      throw new SliceApiError("bad_request", "hosts must be an array of host names");
    }
    if (mode !== undefined && mode !== "egress" && mode !== "code") throw new SliceApiError("bad_request", 'mode must be "egress" or "code"');
    if (value === undefined && hosts === undefined && mode === undefined) throw new SliceApiError("bad_request", "secrets.set needs a value, hosts or a mode");
    return { value: value as string | undefined, hosts: hosts as string[] | undefined, mode: mode as SecretInput["mode"] };
  };

  return {
    mode: backend.mode,
    async evalSandbox(code, callOptions) {
      ensureOpen();
      if (typeof code !== "string" || code.length === 0) {
        throw new SliceApiError("bad_request", "code must be a non-empty string");
      }
      return backend.evalSandbox(code, callOptions);
    },
    async uploadCas(bytes) {
      ensureOpen();
      return backend.uploadCas(bytes);
    },
    functions: {
      async invoke(fn, input, opts) {
        return remote("functions.invoke").invoke(name(fn), input, opts);
      },
      async runs(fn, query) {
        return remote("functions.runs").runs(name(fn), query);
      },
    },
    artifacts: {
      async list(query) {
        if (query?.runId !== undefined) id(query.runId, "a run id");
        return remote("artifacts.list").artifacts.list(query);
      },
      async listRun(runId) {
        return remote("artifacts.listRun").artifacts.listRun(id(runId, "a run id"));
      },
      async download(artifactId) {
        return remote("artifacts.download").artifacts.download(id(artifactId, "an artifact id"));
      },
      async delete(artifactId) {
        return remote("artifacts.delete").artifacts.delete(id(artifactId, "an artifact id"));
      },
      async deleteRun(runId) {
        return remote("artifacts.deleteRun").artifacts.deleteRun(id(runId, "a run id"));
      },
    },
    secrets: {
      async list() {
        return remote("secrets.list").secrets.list();
      },
      async set(n, input) {
        return remote("secrets.set").secrets.set(secretName(n), secretInput(input));
      },
      async delete(n, options) {
        return remote("secrets.delete").secrets.delete(secretName(n), { force: options?.force === true });
      },
    },
    async close() {
      if (closed) return;
      closed = true;
      await backend.close();
    },
  };
}
