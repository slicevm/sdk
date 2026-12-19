# @slicevm/langchain

A code execution tool for [LangChain.js](https://docs.langchain.com/oss/javascript/langchain/overview):
the model writes JavaScript or TypeScript and it runs in a [Slice](https://slicevm.com) sandbox,
on your machine during development and on Slice Cloud in production. Each call gets a fresh
isolate with no network, file system, environment or subprocess access unless you grant it, and
hard fuel, memory and time limits.

```sh
npm i @slicevm/langchain @langchain/core langchain
npm i -D @slicevm/cli   # only needed to run locally
```

```ts
import { createAgent } from "langchain";
import { SliceSandbox } from "@slicevm/langchain";

const agent = createAgent({
  model: "anthropic:claude-sonnet-5-5",
  tools: [new SliceSandbox()],
});

const { messages } = await agent.invoke({
  messages: [{ role: "user", content: "What is the 50th Fibonacci number? Compute it." }],
});

console.log(messages.at(-1)?.content);
```

`SliceSandbox` is a `StructuredTool`, so it works anywhere LangChain and LangGraph take tools
(`createAgent`, `model.bindTools()`, `ToolNode`). The model sees it as `execute_code`.

Without an API key the code runs locally through the `slice` binary from `@slicevm/cli`. Set
`SLICE_API_KEY` (a key with eval access from [slicevm.com/console](https://slicevm.com/console/))
and the same tool runs on Slice Cloud.

## Options

`new SliceSandbox(options?)`. The model only sends `code`; limits and grants come from you.

| Option | Default | |
| :--- | :--- | :--- |
| `fuel`, `memoryKb`, `timeoutMs` | plan maximum on Slice Cloud; 25,000,000 fuel and 8,192 KB locally | Limits per run |
| `allowNet` | `[]` | Hosts the code may reach, for example `["api.github.com"]`. The tool description tells the model which |
| `auditEgress` | | Secrets that must never leave the sandbox, in raw, Base64 or Base64URL form |
| `secrets` | | Names of your account's [secrets](https://slicevm.com/docs/cloud/secrets/) the code may use as `process.env.NAME` (Slice Cloud, a key with `secrets:use`). Each is sent only to its own hosts, which must also be in `allowNet`. The code, and so the model, sees a stand-in, never the value. The tool description names them |
| `artifacts` | `true` | Files written under `/artifacts` come back with the result; `false` refuses that path too |
| `deterministicSeed` | | Seeds `Math.random` and the clock for reproducible runs |
| `client` | | A client from `createSlice()` in `@slicevm/sdk`, to share it or close it yourself |
| `apiKey`, `baseUrl`, `local` | | Used to create the client when `client` is not given |
| `name` | `execute_code` | The tool name the model sees |
| `description` | | Replaces the tool description the model sees |
| `imagesToModel` | `false` | Send PNG, JPEG, GIF and WebP files the code writes to the model as images (see below) |
| `maxOutputChars` | `20000` | Longest console output sent to the model |

Plus the usual LangChain tool parameters (`callbacks`, `tags`, `metadata`, `verbose`).
`await sandbox.close()` closes the client the tool created; a client passed in `client` is left
open.

## What the model is told

The default tool description tells the model how a result is returned (top-level `return` or
the last expression, top-level `await` works), that each call starts from a clean state, that
Node built-ins and Web APIs are available but npm packages are not (importing one fails with a
module-not-found error), which hosts it may reach, that only `/artifacts` is writable, and that
a refused call throws an error with a code such as `ERR_SLICE_NET_DENIED`. Pass `description`
to replace it.

## Result

The tool uses `responseFormat: "content_and_artifact"`. The `ToolMessage` content is what the
model sees: the run as JSON, without file bytes. The `ToolMessage` artifact is the full run, for
your app:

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

A sandbox limit is not an exception: the model sees `ok: false` and `error` and can fix its
code. API errors (invalid key, quota) throw a `SliceApiError`.

## Files

```ts
import { ToolMessage } from "@langchain/core/messages";

const { messages } = await agent.invoke({
  messages: [{ role: "user", content: "Plot monthly revenue from this CSV as an SVG chart in /artifacts/revenue.svg: ..." }],
});

for (const m of messages) {
  if (ToolMessage.isInstance(m) && m.name === "execute_code") {
    for (const file of m.artifact.artifacts) console.log(file.name, file.size);
  }
}
```

On Slice Cloud with a console key, files are also kept for a while (Free 1 day, Pro 7,
Growth 14, Scale 30), and each entry has a signed `url`.

### Images to the model

With `imagesToModel: true`, image files are added to the tool result as image blocks, so the
model can look at a chart it drew. The model provider must accept images in tool results:
Anthropic models do, and so does `ChatOpenAI` with `useResponsesApi: true`. OpenAI Chat
Completions (the `ChatOpenAI` default) rejects them with a 400 error, which is why this is off by
default.

## Docs

[slicevm.com/docs/integrations/langchain](https://slicevm.com/docs/integrations/langchain/)

## License

MIT
