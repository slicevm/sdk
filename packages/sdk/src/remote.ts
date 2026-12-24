import { randomUUID } from "node:crypto";
import { SliceApiError, codeForStatus, isApiErrorCode } from "./errors.js";
import { parseServerTiming } from "./server-timing.js";
import { sealSecret, type SecretsPublicKey } from "./seal.js";
import type { CasUploadResult, CronPreview, EvalRequest, FunctionRunPage, KeptArtifact, KeptArtifactPage, SandboxResult, Schedule, ScheduleInput, ScheduleList, SecretInput, SecretList, SecretSetResult } from "./types.js";
import type { ArtifactListQuery, Backend, EvalCallOptions, EvalSandboxResult, InvokeOptions, InvokeResult, RemoteApis, RunLogQuery } from "./client.js";

export const DEFAULT_BASE_URL = "https://api.slicevm.com";
const MAX_RETRIES = 3;
/** `429 rate_limited` (burst bucket or runs in flight) clears within seconds; wait longer for it. */
const RATE_LIMIT_RETRIES = 8;
const RETRY_BASE_MS = 200;
const RETRY_MAX_MS = 5_000;

export interface RemoteConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Exponential backoff with jitter; honors a `Retry-After` header in seconds when present. */
function retryDelay(attempt: number, retryAfter: string | null): number {
  const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, RETRY_MAX_MS);
  const base = RETRY_BASE_MS * 2 ** attempt;
  return Math.min(base + Math.random() * base * 0.25, RETRY_MAX_MS);
}

async function toApiError(res: Response): Promise<SliceApiError> {
  const requestId = res.headers.get("x-slice-request-id");
  let code = codeForStatus(res.status);
  let message = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: { code?: unknown; message?: unknown } };
    if (isApiErrorCode(body?.error?.code)) code = body.error.code;
    if (typeof body?.error?.message === "string") message = body.error.message;
  } catch {
    // Non-JSON body (proxy or load balancer page): keep the status-derived code.
  }
  return new SliceApiError(code, message, res.status, requestId);
}

/** Query string from the defined values of `q` (empty when none). */
function qs(q: object): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

// A loop instead of /\/+$/, which backtracks quadratically on long runs of slashes.
function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) end--;
  return url.slice(0, end);
}

export class RemoteBackend implements Backend {
  readonly mode = "remote" as const;
  readonly #config: RemoteConfig;
  /** The gateway key secrets are sealed to, fetched on first use and again after `409 stale_key`. */
  #secretsKey: SecretsPublicKey | null = null;

  constructor(config: RemoteConfig) {
    this.#config = { ...config, baseUrl: trimTrailingSlashes(config.baseUrl) };
  }

  async #post(path: string, body: string | Uint8Array | ArrayBuffer, contentType: string, headers?: Record<string, string>): Promise<Response> {
    return this.#request("POST", path, body, contentType, "follow", headers);
  }

  /** One API call with retries on 503 and on `429 rate_limited`; throws `SliceApiError` otherwise. */
  async #request(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: string | Uint8Array | ArrayBuffer,
    contentType?: string,
    redirect: "follow" | "manual" = "follow",
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const url = `${this.#config.baseUrl}${path}`;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(url, {
          method,
          headers: {
            authorization: `Bearer ${this.#config.apiKey}`,
            ...(contentType ? { "content-type": contentType } : {}),
            accept: "application/json",
            ...headers,
          },
          ...(body !== undefined ? { body } : {}),
          redirect,
          signal: AbortSignal.timeout(this.#config.timeoutMs),
        });
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name === "TimeoutError" || name === "AbortError") {
          throw new SliceApiError("timeout", `request to ${path} timed out after ${this.#config.timeoutMs} ms`, 0, null, { cause: err });
        }
        throw new SliceApiError("network_error", `request to ${path} failed: ${(err as Error)?.message ?? err}`, 0, null, { cause: err });
      }
      if (res.status === 503 && attempt < MAX_RETRIES) {
        await res.body?.cancel().catch(() => {});
        await sleep(retryDelay(attempt, res.headers.get("retry-after")));
        continue;
      }
      if (res.status === 429) {
        const err = await toApiError(res);
        if (err.code === "rate_limited" && attempt < RATE_LIMIT_RETRIES) {
          await sleep(retryDelay(attempt, res.headers.get("retry-after")));
          continue;
        }
        throw err;
      }
      if (!res.ok && !(redirect === "manual" && res.status >= 300 && res.status < 400)) throw await toApiError(res);
      return res;
    }
  }

  async #publicKey(refresh: boolean): Promise<SecretsPublicKey> {
    if (!this.#secretsKey || refresh) {
      const res = await this.#request("GET", "/v1/manage/secrets/public-key");
      const body = (await res.json()) as SecretsPublicKey;
      this.#secretsKey = { keyId: String(body.keyId), publicKey: String(body.publicKey), accountId: String(body.accountId) };
    }
    return this.#secretsKey;
  }

  readonly remote: RemoteApis = {
    invoke: async (name: string, input?: unknown, options: InvokeOptions = {}): Promise<InvokeResult> => {
      const payload: Record<string, unknown> = { input: input ?? null };
      if (options.artifacts !== undefined) payload.artifacts = options.artifacts;
      const res = await this.#post(`/v1/functions/${name}/invoke`, JSON.stringify(payload), "application/json");
      const body = (await res.json()) as InvokeResult;
      return { ...body, requestId: res.headers.get("x-slice-request-id"), serverTiming: parseServerTiming(res.headers.get("server-timing")) };
    },
    runs: async (name: string, query: RunLogQuery = {}): Promise<FunctionRunPage> => {
      const res = await this.#request("GET", `/v1/functions/${name}/runs${qs(query)}`);
      return (await res.json()) as FunctionRunPage;
    },
    artifacts: {
      list: async (query: ArtifactListQuery = {}): Promise<KeptArtifactPage> => {
        const res = await this.#request("GET", `/v1/artifacts${qs(query)}`);
        return (await res.json()) as KeptArtifactPage;
      },
      listRun: async (runId: string): Promise<KeptArtifact[]> => {
        const res = await this.#request("GET", `/v1/runs/${runId}/artifacts`);
        return ((await res.json()) as KeptArtifactPage).artifacts;
      },
      download: async (id: string): Promise<Uint8Array> => {
        // The API answers 302 to a signed storage link; fetch that without the API key.
        const res = await this.#request("GET", `/v1/artifacts/${id}`, undefined, undefined, "manual");
        const location = res.headers.get("location");
        if (!location) throw new SliceApiError("internal", `no download link for ${id}`, res.status, res.headers.get("x-slice-request-id"));
        let file: Response;
        try {
          file = await fetch(location, { signal: AbortSignal.timeout(this.#config.timeoutMs) });
        } catch (err) {
          throw new SliceApiError("network_error", `download of ${id} failed: ${(err as Error)?.message ?? err}`, 0, null, { cause: err });
        }
        if (!file.ok) throw new SliceApiError(file.status === 404 ? "not_found" : "internal", `download of ${id} returned HTTP ${file.status}`, file.status, null);
        return new Uint8Array(await file.arrayBuffer());
      },
      delete: async (id: string): Promise<boolean> => {
        try {
          await this.#request("DELETE", `/v1/artifacts/${id}`);
          return true;
        } catch (err) {
          if (err instanceof SliceApiError && err.code === "not_found") return false;
          throw err;
        }
      },
      deleteRun: async (runId: string): Promise<number> => {
        const res = await this.#request("DELETE", `/v1/runs/${runId}/artifacts`);
        return ((await res.json()) as { deleted: number }).deleted;
      },
    },
    secrets: {
      list: async (): Promise<SecretList> => {
        const res = await this.#request("GET", "/v1/manage/secrets");
        return (await res.json()) as SecretList;
      },
      set: async (name: string, input: SecretInput): Promise<SecretSetResult> => {
        for (let attempt = 0; ; attempt++) {
          const payload: Record<string, unknown> = {};
          if (input.value !== undefined) payload.envelope = sealSecret(await this.#publicKey(attempt > 0), name, input.value);
          if (input.hosts !== undefined) payload.hosts = input.hosts;
          if (input.mode !== undefined) payload.mode = input.mode;
          try {
            const res = await this.#post(`/v1/manage/secrets/${name}`, JSON.stringify(payload), "application/json");
            return (await res.json()) as SecretSetResult;
          } catch (err) {
            // The gateway key was rotated since it was fetched: fetch it again and seal once more.
            if (attempt === 0 && input.value !== undefined && err instanceof SliceApiError && err.code === "stale_key") continue;
            throw err;
          }
        }
      },
      delete: async (name: string, options: { force?: boolean } = {}): Promise<boolean> => {
        try {
          await this.#request("DELETE", `/v1/manage/secrets/${name}${options.force ? "?force=1" : ""}`);
          return true;
        } catch (err) {
          if (err instanceof SliceApiError && err.code === "not_found") return false;
          throw err;
        }
      },
    },
    schedules: {
      list: async (fn?: string): Promise<ScheduleList> => {
        const res = await this.#request("GET", fn === undefined ? "/v1/manage/schedules" : `/v1/manage/functions/${fn}/schedules`);
        return (await res.json()) as ScheduleList;
      },
      create: async (fn: string, input: ScheduleInput): Promise<Schedule> => {
        // One key per call: a retry after a 503 cannot add the schedule twice.
        const res = await this.#post(`/v1/manage/functions/${fn}/schedules`, JSON.stringify(input), "application/json", { "idempotency-key": randomUUID() });
        return ((await res.json()) as { schedule: Schedule }).schedule;
      },
      update: async (id: string, changes: Partial<ScheduleInput>): Promise<Schedule> => {
        const res = await this.#post(`/v1/manage/schedules/${id}`, JSON.stringify(changes), "application/json");
        return ((await res.json()) as { schedule: Schedule }).schedule;
      },
      delete: async (id: string): Promise<boolean> => {
        try {
          await this.#request("DELETE", `/v1/manage/schedules/${id}`);
          return true;
        } catch (err) {
          if (err instanceof SliceApiError && err.code === "not_found") return false;
          throw err;
        }
      },
      preview: async (cron: string): Promise<CronPreview> => {
        const res = await this.#request("GET", `/v1/manage/schedules/preview${qs({ cron })}`);
        return (await res.json()) as CronPreview;
      },
    },
  };

  async evalSandbox(code: string, options: EvalCallOptions = {}): Promise<EvalSandboxResult> {
    const { casDigest, hostCalls, ...sandboxOptions } = options;
    if (hostCalls !== undefined) {
      throw new SliceApiError("unsupported", "hostCalls run only in local mode (createSlice({ local: true })); Slice Cloud refuses Slice.hostCall");
    }
    const request: EvalRequest = { code };
    if (casDigest !== undefined) request.casDigest = casDigest;
    if (Object.keys(sandboxOptions).length > 0) request.options = sandboxOptions;

    const res = await this.#post("/v1/sandbox/eval", JSON.stringify(request), "application/json");
    const body = (await res.json()) as SandboxResult;
    return {
      ...body,
      requestId: res.headers.get("x-slice-request-id"),
      serverTiming: parseServerTiming(res.headers.get("server-timing")),
    };
  }

  async uploadCas(bytes: Uint8Array | ArrayBuffer): Promise<CasUploadResult> {
    const res = await this.#post("/v1/cas/upload", bytes, "application/octet-stream");
    return (await res.json()) as CasUploadResult;
  }

  async close(): Promise<void> {
    // Stateless: nothing to release.
  }
}
