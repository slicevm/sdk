# @slicevm/ai-sdk

A code execution tool for the [AI SDK](https://ai-sdk.dev): the model writes JavaScript or
TypeScript and it runs in a [Slice](https://slicevm.com) sandbox, on your machine during
development and on Slice Cloud in production. Each call gets a fresh isolate with no network,
file system, environment or subprocess access unless you grant it, and hard fuel, memory and
time limits.

```sh
npm i @slicevm/ai-sdk ai
npm i -D @slicevm/cli   # only needed to run locally
```

```ts
import { generateText, isStepCount } from "ai";
import { executeCode } from "@slicevm/ai-sdk";

const { text } = await generateText({
  model: "anthropic/claude-sonnet-5.5",
  tools: { executeCode: executeCode() },
  stopWhen: isStepCount(5),
  prompt: "What is the 50th Fibonacci number? Compute it.",
});

console.log(text);
```

Without an API key the code runs locally through the `slice` binary from `@slicevm/cli`. Set
`SLICE_API_KEY` (a key with eval access from [slicevm.com/console](https://slicevm.com/console/))
and the same tool runs on Slice Cloud.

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
| `description` | | Replaces the tool description the model sees |
| `imagesToModel` | `true` | Send PNG, JPEG, GIF and WebP files the code writes to the model as images |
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

The model gets the run as JSON without the file bytes, plus image files as images, so it can
look at a chart it drew. Your app gets the full result, including the bytes, in the tool result
(`steps[i].toolResults`), for example to save or display the files.

A sandbox limit is not an exception: the model sees `ok: false` and `error` and can fix its
code. API errors (invalid key, quota) throw a `SliceApiError` and surface as a tool error.

## Files

```ts
const { steps } = await generateText({
  model,
  tools: { executeCode: executeCode() },
  stopWhen: isStepCount(5),
  prompt: "Plot monthly revenue from this CSV as an SVG chart and save it to /artifacts/revenue.svg: ...",
});

for (const r of steps.flatMap((s) => s.toolResults)) {
  if (r.dynamic) continue;
  for (const file of r.output.artifacts) console.log(file.name, file.size);
}
```

On Slice Cloud with a console key, files are also kept for a while (Free 1 day, Pro 7,
Growth 14, Scale 30), and each entry has a signed `url`.

## Docs

[slicevm.com/docs/integrations/ai-sdk](https://slicevm.com/docs/integrations/ai-sdk/)

## License

MIT
