# @slicevm/mastra

A code execution tool for [Mastra](https://mastra.ai) agents: the model writes JavaScript or
TypeScript and it runs in a [Slice](https://slicevm.com) sandbox, on your machine during
development and on Slice Cloud in production. Each call gets a fresh isolate with no network,
file system, environment or subprocess access unless you grant it, and hard fuel, memory and
time limits.

```sh
npm i @slicevm/mastra @mastra/core zod
npm i -D @slicevm/cli   # only needed to run locally
```

```ts
import { Agent } from "@mastra/core/agent";
import { executeCode } from "@slicevm/mastra";

const agent = new Agent({
  id: "analyst",
  name: "Analyst",
  instructions: "Use the executeCode tool for calculations and data work.",
  model: "openai/gpt-5-mini",
  tools: { executeCode: executeCode() },
});

const result = await agent.generate("What is the 50th Fibonacci number? Compute it.", { maxSteps: 5 });
console.log(result.text);
```

`executeCode()` returns a tool made with Mastra's `createTool`, so it also works in workflow
steps and on a Mastra MCP server.

Without an API key the code runs locally through the `slice` binary from `@slicevm/cli`. Set
`SLICE_API_KEY` (a key with eval access from [slicevm.com/console](https://slicevm.com/console/))
and the same tool runs on Slice Cloud.

### Tool, not workspace sandbox

Mastra workspace sandboxes (`new Workspace({ sandbox })`) run shell commands and processes in a
full machine. Slice runs JavaScript and TypeScript in isolates with no shell, so it plugs in as a
tool: the model sends code, not commands.

## Options

`executeCode(options?)`. The model only sends `code`; limits and grants come from you.

| Option | Default | |
| :--- | :--- | :--- |
| `fuel`, `memoryKb`, `timeoutMs` | plan maximum on Slice Cloud; 25,000,000 fuel and 8,192 KB locally | Limits per run |
| `allowNet` | `[]` | Hosts the code may reach, for example `["api.github.com"]`. The tool description tells the model which |
| `auditEgress` | | Secrets that must never leave the sandbox, in raw, Base64 or Base64URL form |
| `secrets` | | Names of your account's [secrets](https://slicevm.com/docs/cloud/secrets/) the code may use as `process.env.NAME` (Slice Cloud, a key with `secrets:use`). Each is sent only to its own hosts, which must also be in `allowNet`. The code, and so the model, sees a stand-in, never the value. The tool description names them |
| `artifacts` | `true` | Files written under `/artifacts` come back with the result; `false` refuses that path too |
| `deterministicSeed` | | Seeds `Math.random` and the clock for reproducible runs |
| `client` | | A client from `createSlice()` in `@slicevm/sdk`, to share it or call `close()` yourself |
| `apiKey`, `baseUrl`, `local` | | Used to create the client when `client` is not given |
| `id` | `execute_code` | The tool id (the model sees the key you give the tool in `tools`) |
| `description` | | Replaces the tool description the model sees |
| `maxOutputChars` | `20000` | Longest console output sent to the model |

## What the model is told

The default tool description tells the model how a result is returned (top-level `return` or
the last expression, top-level `await` works), that each call starts from a clean state, that
Node built-ins and Web APIs are available but npm packages are not (importing one fails with a
module-not-found error), which hosts it may reach, that only `/artifacts` is writable, and that
a refused call throws an error with a code such as `ERR_SLICE_NET_DENIED`. Pass `description`
to replace it.

## Result

`execute` returns:

```ts
{
  ok: boolean;
  result: unknown;            // top-level return or last expression
  stdout: string[];           // console output, one entry per line
  error: string | null;       // uncaught error or sandbox limit, e.g. "CpuFuelExhausted: ..."
  exitCode?: number;
  deniedCapabilities?: string[]; // refused network, file, subprocess or env access
  artifacts: { name, size, contentType, sha256, data /* Base64 */, url? }[];
  skippedArtifacts?: { path, reason }[];
  runId?: string;             // request id on Slice Cloud
}
```

The model gets the run as JSON without the file bytes (`toModelOutput`). Your app gets the full
result, including the bytes, in the tool results, for example to save or display the files.

A sandbox limit is not an exception: the model sees `ok: false` and `error` and can fix its
code. API errors (invalid key, quota) throw a `SliceApiError` and surface as a tool error.

## Files

```ts
const result = await agent.generate("Plot monthly revenue from this CSV as an SVG chart in /artifacts/revenue.svg: ...", {
  maxSteps: 5,
});

for (const step of result.steps) {
  for (const r of step.toolResults) {
    const out = r.payload.result as ExecuteCodeOutput;
    for (const file of out.artifacts) console.log(file.name, file.size);
  }
}
```

`ExecuteCodeOutput` is exported from `@slicevm/mastra`. On Slice Cloud with a console key, files
are also kept for a while (Free 1 day, Pro 7, Growth 14, Scale 30), and each entry has a signed
`url`.

## Docs

[slicevm.com/docs/integrations/mastra](https://slicevm.com/docs/integrations/mastra/)

## License

MIT
