// LangChain.js tool for Slice: let a model run JavaScript or TypeScript in a Slice sandbox,
// locally through the slice binary or on Slice Cloud.
import { StructuredTool, type ToolParams } from "@langchain/core/tools";
import {
  createSlice,
  type Artifact,
  type CreateSliceOptions,
  type SandboxEvalOptions,
  type SkippedArtifact,
  type SliceClient,
} from "@slicevm/sdk";

export interface SliceSandboxOptions
  extends ToolParams,
    Pick<
      SandboxEvalOptions,
      "fuel" | "memoryKb" | "timeoutMs" | "allowNet" | "auditEgress" | "deterministicSeed" | "artifacts" | "secrets"
    > {
  /**
   * A client from `createSlice()`, to share one between tools or close it yourself.
   * Without it the tool creates one on first use from `apiKey`, `baseUrl` and `local`:
   * Slice Cloud when an API key is given or `SLICE_API_KEY` is set, otherwise local mode.
   */
  client?: SliceClient;
  apiKey?: CreateSliceOptions["apiKey"];
  baseUrl?: CreateSliceOptions["baseUrl"];
  local?: CreateSliceOptions["local"];
  /** The tool name the model sees. Default `execute_code`. */
  name?: string;
  /** Replaces the tool description the model sees. */
  description?: string;
  /**
   * Send PNG, JPEG, GIF and WebP files the code writes under /artifacts to the model as image
   * blocks. Default false: the model must accept images in tool results, which Anthropic models do
   * and OpenAI Chat Completions does not (use `ChatOpenAI` with `useResponsesApi: true`).
   */
  imagesToModel?: boolean;
  /** Longest stdout, in characters, sent to the model; the rest is cut. Default 20,000. */
  maxOutputChars?: number;
}

export interface SliceSandboxInput {
  code: string;
}

/** A file the code wrote under /artifacts. `data` is Base64 and is not sent to the model. */
export type SliceSandboxArtifact = Pick<Artifact, "name" | "size" | "contentType" | "sha256" | "data" | "url">;

/** The full run, returned as the ToolMessage `artifact`. */
export interface SliceSandboxOutput {
  ok: boolean;
  /** The value of a top-level `return` or of the last expression. */
  result: unknown;
  /** Console output, one entry per line. */
  stdout: string[];
  /** Why the run stopped: an uncaught error or a sandbox limit (fuel, memory, time, capability). */
  error: string | null;
  exitCode?: number;
  /** Network, file, subprocess or environment access the sandbox refused. */
  deniedCapabilities?: string[];
  artifacts: SliceSandboxArtifact[];
  skippedArtifacts?: SkippedArtifact[];
  /** The run's request id on Slice Cloud. */
  runId?: string;
}

/** What the model sees: a JSON string, or text plus image blocks when the code wrote images. */
export type SliceSandboxContent =
  | string
  | Array<{ type: "text"; text: string } | { type: "image"; mimeType: string; data: string }>;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    code: { type: "string", description: "JavaScript or TypeScript source, at most 64 KB." },
  },
  required: ["code"],
  additionalProperties: false,
} as const;

function defaultDescription(allowNet: string[] | undefined, secrets: string[] | undefined): string {
  const net = allowNet?.length
    ? `Network access is limited to ${allowNet.join(", ")}.`
    : "There is no network access.";
  // Bound secrets are the only environment the code has; the model sees their names, never values.
  const env = secrets?.length
    ? ` The environment holds only ${secrets.map((n) => `process.env.${n}`).join(", ")}: API keys that work in requests to their own services. The code sees a stand-in, never the real value, so use them only in those requests.`
    : "";
  return [
    "Run JavaScript or TypeScript in an isolated Slice sandbox and get the result.",
    "The result is the value of a top-level return statement or of the last expression; top-level await works (for example return await main();).",
    "console.log output is captured. Each call starts from a clean state: variables from earlier calls are gone.",
    "Node built-ins (node:crypto, node:zlib, node:buffer, node:util and others) and Web APIs (fetch, URL, TextEncoder, crypto.subtle) are available. npm packages are not installed: importing or requiring one fails with a module-not-found error.",
    `${net} There is no file system, environment or subprocess access, except that files written under /artifacts with node:fs (charts, CSV, reports) are returned.${env}`,
    "A refused call throws an error with a code such as ERR_SLICE_NET_DENIED.",
    "Use it for calculations, data processing and anything that needs exact answers.",
  ].join(" ");
}

/**
 * A LangChain tool that runs model-written JavaScript or TypeScript in a Slice sandbox.
 * The model gets a JSON summary of the run (plus images); the full run, including file
 * bytes, is the ToolMessage `artifact`.
 *
 * ```ts
 * const agent = createAgent({ model, tools: [new SliceSandbox()] });
 * await agent.invoke({ messages: [{ role: "user", content: "What is the 50th Fibonacci number?" }] });
 * ```
 */
export class SliceSandbox extends StructuredTool<typeof INPUT_SCHEMA, SliceSandboxInput, SliceSandboxInput, [SliceSandboxContent, SliceSandboxOutput]> {
  static override lc_name(): string {
    return "SliceSandbox";
  }

  name: string;
  description: string;
  schema = INPUT_SCHEMA;
  override responseFormat = "content_and_artifact";

  private slice: SliceClient | undefined;
  private readonly ownsClient: boolean;
  private readonly clientOptions: CreateSliceOptions;
  private readonly evalOptions: SandboxEvalOptions;
  private readonly imagesToModel: boolean;
  private readonly maxOutputChars: number;

  constructor(options: SliceSandboxOptions = {}) {
    const {
      client,
      apiKey,
      baseUrl,
      local,
      name,
      description,
      imagesToModel = false,
      maxOutputChars = 20_000,
      fuel,
      memoryKb,
      timeoutMs,
      allowNet,
      auditEgress,
      deterministicSeed,
      artifacts,
      secrets,
      ...toolParams
    } = options;
    super(toolParams);
    this.name = name ?? "execute_code";
    this.description = description ?? defaultDescription(allowNet, secrets);
    this.slice = client;
    this.ownsClient = !client;
    this.clientOptions = {};
    if (apiKey !== undefined) this.clientOptions.apiKey = apiKey;
    if (baseUrl !== undefined) this.clientOptions.baseUrl = baseUrl;
    if (local !== undefined) this.clientOptions.local = local;
    const evalOptions: SandboxEvalOptions = {};
    if (fuel !== undefined) evalOptions.fuel = fuel;
    if (memoryKb !== undefined) evalOptions.memoryKb = memoryKb;
    if (timeoutMs !== undefined) evalOptions.timeoutMs = timeoutMs;
    if (allowNet !== undefined) evalOptions.allowNet = allowNet;
    if (auditEgress !== undefined) evalOptions.auditEgress = auditEgress;
    if (deterministicSeed !== undefined) evalOptions.deterministicSeed = deterministicSeed;
    if (artifacts !== undefined) evalOptions.artifacts = artifacts;
    if (secrets !== undefined) evalOptions.secrets = secrets;
    this.evalOptions = evalOptions;
    this.imagesToModel = imagesToModel;
    this.maxOutputChars = maxOutputChars;
  }

  /** Closes the client the tool created. A client passed in `client` is left open. */
  async close(): Promise<void> {
    if (this.ownsClient && this.slice) {
      const slice = this.slice;
      this.slice = undefined;
      await slice.close();
    }
  }

  protected async _call({ code }: SliceSandboxInput): Promise<[SliceSandboxContent, SliceSandboxOutput]> {
    this.slice ??= createSlice(this.clientOptions);
    const res = await this.slice.evalSandbox(code, this.evalOptions);
    const out: SliceSandboxOutput = {
      ok: res.ok,
      result: res.result,
      stdout: res.stdout,
      error: res.violation,
      artifacts: (res.artifacts ?? []).map(({ name, size, contentType, sha256, data, url }) =>
        url ? { name, size, contentType, sha256, data, url } : { name, size, contentType, sha256, data },
      ),
    };
    if (res.exitCode !== undefined) out.exitCode = res.exitCode;
    if (res.deniedCapabilities?.length) out.deniedCapabilities = res.deniedCapabilities;
    if (res.skippedArtifacts?.length) out.skippedArtifacts = res.skippedArtifacts;
    if (res.requestId) out.runId = res.requestId;
    return [modelContent(out, this.imagesToModel, this.maxOutputChars), out];
  }
}

/** What the model sees: the run as JSON without file bytes, then image files as images. */
export function modelContent(
  output: SliceSandboxOutput,
  imagesToModel = false,
  maxOutputChars = 20_000,
): SliceSandboxContent {
  let stdout = output.stdout.join("\n");
  if (stdout.length > maxOutputChars) {
    stdout = `${stdout.slice(0, maxOutputChars)}\n[${stdout.length - maxOutputChars} more characters cut]`;
  }
  const summary: Record<string, unknown> = { ok: output.ok, result: output.result, stdout };
  if (output.error) summary.error = output.error;
  if (output.exitCode !== undefined) summary.exitCode = output.exitCode;
  if (output.deniedCapabilities) summary.deniedCapabilities = output.deniedCapabilities;
  if (output.artifacts.length) {
    summary.files = output.artifacts.map(({ name, size, contentType }) => ({ name, size, contentType }));
  }
  if (output.skippedArtifacts) summary.skippedFiles = output.skippedArtifacts;

  const text = JSON.stringify(summary);
  const images = imagesToModel ? output.artifacts.filter((a) => IMAGE_TYPES.has(a.contentType)) : [];
  if (!images.length) return text;
  return [
    { type: "text", text },
    ...images.map((a) => ({ type: "image" as const, mimeType: a.contentType, data: a.data })),
  ];
}
