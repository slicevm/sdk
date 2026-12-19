// Mastra tool for Slice: let an agent run JavaScript or TypeScript in a Slice sandbox,
// locally through the slice binary or on Slice Cloud.
import { createTool, type Tool } from "@mastra/core/tools";
import { z } from "zod";
import {
  createSlice,
  type Artifact,
  type CreateSliceOptions,
  type SandboxEvalOptions,
  type SkippedArtifact,
  type SliceClient,
} from "@slicevm/sdk";

export interface ExecuteCodeOptions
  extends Pick<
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
  /** The tool id. Default `execute_code`. */
  id?: string;
  /** Replaces the tool description the model sees. */
  description?: string;
  /** Longest stdout, in characters, sent to the model; the rest is cut. Default 20,000. */
  maxOutputChars?: number;
}

export interface ExecuteCodeInput {
  code: string;
}

/** A file the code wrote under /artifacts. `data` is Base64 and is not sent to the model. */
export type ExecuteCodeArtifact = Pick<Artifact, "name" | "size" | "contentType" | "sha256" | "data" | "url">;

export interface ExecuteCodeOutput {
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
  artifacts: ExecuteCodeArtifact[];
  skippedArtifacts?: SkippedArtifact[];
  /** The run's request id on Slice Cloud. */
  runId?: string;
}

const INPUT_SCHEMA = z.object({
  code: z.string().describe("JavaScript or TypeScript source, at most 64 KB."),
});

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
 * A Mastra tool that runs model-written JavaScript or TypeScript in a Slice sandbox.
 * The model gets a JSON summary of the run; the tool result keeps everything, file bytes included.
 *
 * ```ts
 * const agent = new Agent({
 *   id: "analyst",
 *   name: "Analyst",
 *   instructions: "Use the executeCode tool for calculations.",
 *   model: "openai/gpt-5-mini",
 *   tools: { executeCode: executeCode() },
 * });
 * ```
 */
export function executeCode(options: ExecuteCodeOptions = {}): Tool<ExecuteCodeInput, ExecuteCodeOutput> {
  const { client, apiKey, baseUrl, local, id, description, maxOutputChars = 20_000, ...evalOptions } = options;

  let slice: SliceClient | undefined = client;
  const getClient = (): SliceClient => {
    if (!slice) {
      const clientOptions: CreateSliceOptions = {};
      if (apiKey !== undefined) clientOptions.apiKey = apiKey;
      if (baseUrl !== undefined) clientOptions.baseUrl = baseUrl;
      if (local !== undefined) clientOptions.local = local;
      slice = createSlice(clientOptions);
    }
    return slice;
  };

  return createTool({
    id: id ?? "execute_code",
    description: description ?? defaultDescription(evalOptions.allowNet, evalOptions.secrets),
    inputSchema: INPUT_SCHEMA,
    execute: async (input): Promise<ExecuteCodeOutput> => {
      const res = await getClient().evalSandbox(input.code, evalOptions);
      const out: ExecuteCodeOutput = {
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
      return out;
    },
    // Mastra calls this with the output on some paths and with { toolCallId, input, output } on others.
    toModelOutput: (arg: unknown) => {
      const output = isWrapped(arg) ? arg.output : (arg as ExecuteCodeOutput);
      return { type: "text", value: modelText(output, maxOutputChars) };
    },
    // Without an outputSchema Mastra types the output as unknown; execute above returns ExecuteCodeOutput.
  }) as unknown as Tool<ExecuteCodeInput, ExecuteCodeOutput>;
}

function isWrapped(arg: unknown): arg is { toolCallId: string; output: ExecuteCodeOutput } {
  return typeof arg === "object" && arg !== null && "toolCallId" in arg && "output" in arg;
}

/** What the model sees: the run as JSON, without file bytes. */
export function modelText(output: ExecuteCodeOutput, maxOutputChars = 20_000): string {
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
  return JSON.stringify(summary);
}
