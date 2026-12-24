<div align="center">

# Slice SDK, CLI and MCP server

**Give your AI a safe place to run code, and publish your own tools, in a minute.**
On your machine for free, or on Slice Cloud with a free account.

[![CI](https://github.com/slicevm/sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/slicevm/sdk/actions/workflows/ci.yml)
[![@slicevm/sdk](https://img.shields.io/npm/v/@slicevm/sdk?label=%40slicevm%2Fsdk&color=cb3837)](https://www.npmjs.com/package/@slicevm/sdk)
[![@slicevm/mcp](https://img.shields.io/npm/v/@slicevm/mcp?label=%40slicevm%2Fmcp&color=cb3837)](https://www.npmjs.com/package/@slicevm/mcp)
[![@slicevm/cli](https://img.shields.io/npm/v/@slicevm/cli?label=%40slicevm%2Fcli&color=cb3837)](https://www.npmjs.com/package/@slicevm/cli)
[![npm downloads](https://img.shields.io/npm/dm/@slicevm/sdk?label=downloads)](https://www.npmjs.com/package/@slicevm/sdk)
[![npm provenance](https://img.shields.io/badge/npm-provenance-2ea44f)](https://docs.npmjs.com/generating-provenance-statements)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-339933)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/types-included-3178c6)](packages/sdk/src/types.ts)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Python SDK](https://img.shields.io/pypi/v/slicevm?label=python%20sdk&color=3775a9)](https://github.com/slicevm/sdk-python)
[![Slice Cloud](https://img.shields.io/badge/Slice%20Cloud-free%20plan-1a5ae0)](https://slicevm.com/pricing/)

[Website](https://slicevm.com) |
[Docs](https://slicevm.com/docs/cloud/) |
[Playground](https://slicevm.com/playground/) |
[Pricing](https://slicevm.com/pricing/) |
[Runtime](https://github.com/slicevm/slice) |
[Python](https://github.com/slicevm/sdk-python)

</div>

---

Your agent writes code. Your customers upload formulas, plugins and transforms. Somebody has
to run that code, and it should not be your server, your network or your secrets.

[Slice](https://github.com/slicevm/slice) is a Rust microVM runtime for JavaScript and
TypeScript. Each run gets a fresh isolate that boots in **0.87 µs** (median, Linux, runtime 0.17), has no network
unless you grant it, cannot read your environment, and stops at a hard memory, CPU and time limit.
This repository holds the npm packages that put it in your hands:

| Package | Use it for |
| :--- | :--- |
| [`@slicevm/mcp`](packages/mcp) | Give Claude, Cursor, VS Code or any MCP client a safe place to run code. |
| [`@slicevm/cli`](packages/cli) | `slice cloud`: sign up, then deploy TypeScript functions and whole MCP servers from the terminal. Also the local runtime. |
| [`@slicevm/sdk`](packages/sdk) | Run untrusted code from your Node.js or TypeScript app. Zero dependencies. |
| [`@slicevm/ai-sdk`](packages/ai-sdk) | A code execution tool for the [AI SDK](https://ai-sdk.dev): models run code in a sandbox. |
| [`@slicevm/langchain`](packages/langchain) | The same tool for [LangChain.js](https://docs.langchain.com/oss/javascript/langchain/overview) and LangGraph agents. |
| [`@slicevm/mastra`](packages/mastra) | The same tool for [Mastra](https://mastra.ai) agents. |

Using Python? The same SDK, MCP server and agent tools (LangChain, OpenAI Agents SDK) are on PyPI:
`pip install "slicevm[local]"`, from [slicevm/sdk-python](https://github.com/slicevm/sdk-python).

## Why Slice

- **Safe by default.** No network, filesystem, subprocess or environment access unless you
  allow it. A refused call throws a catchable error with a stable code, and every attempt is
  reported back to you.
- **Hard limits that hold.** A deterministic fuel budget, a heap cage and a wall-clock limit.
  Infinite loops, memory bombs and runaway regular expressions end as a clean `violation`,
  never as an outage.
- **Secrets cannot leak.** Name your secrets in `auditEgress` and any outgoing request that
  contains one, raw or Base64 encoded, is stopped before it leaves.
- **Fast enough to call per request.** Microsecond cold starts mean a fresh sandbox for every
  call, with no warm pool to manage and no state left over between runs.
- **Same API, local or hosted.** Develop offline against the free local runtime, then set
  `SLICE_API_KEY` and the same code runs on Slice Cloud.
- **Agents know the rules.** The MCP server tells the agent at connect time what is built in, what
  persists, and exactly what this session grants, and serves the `Slice` type declarations as a
  resource. A missing npm package fails with `ERR_MODULE_NOT_FOUND` instead of a silent `undefined`.
- **Replayable.** Seed `Math.random` and `Date.now` to reproduce a run exactly, and roll state
  back with `Slice.checkpoint()` and `Slice.restore()`.

## Untrusted code, contained

Every run starts with no filesystem, network, environment or subprocess access. What happens
when the code misbehaves, the same locally and on Slice Cloud:

| The code does | You get |
| :--- | :--- |
| `while (true) {}` | `ok: false`, `violation: "CpuFuelExhausted: ..."`: the fuel budget stops it deterministically, in microseconds |
| `"x".repeat(1e9)` | `MemoryCeilingExceeded`: the heap cage refuses it; your process is untouched |
| `await fetch("http://169.254.169.254/latest/meta-data/")` | A catchable `ERR_SLICE_NET_DENIED`: no network unless you allow a host, and metadata and private addresses stay blocked even then |
| `fetch("https://api.partner.com/?k=" + btoa(secret))` | `EgressDlpViolation`: even to a host you allowed, a secret named in `auditEgress` is caught raw or Base64 encoded before anything leaves |
| `/^(a+)+$/.test("a".repeat(32) + "b")` | `CpuFuelExhausted` or `WallClockExceeded`, whichever limit comes first, instead of a stuck worker |

Every refused attempt, including ones the code caught, is listed in `deniedCapabilities`.

## Start in one line: give your AI agent a sandbox

```sh
claude mcp add slice -- npx -y @slicevm/mcp
```

That is all. Your agent can now run TypeScript and JavaScript in a fresh, locked-down isolate
on your machine, with no account and no network unless you allow it. Ask it to compute,
parse, transform or test something and it writes and runs the code itself.

Any other MCP client (Claude Desktop, Cursor, Windsurf, VS Code) takes the same command:

```json
{
  "mcpServers": {
    "slice": { "command": "npx", "args": ["-y", "@slicevm/mcp"] }
  }
}
```

Setup for every client and the tool reference: [`@slicevm/mcp`](packages/mcp).

## Publish your own tools: four commands

Write a TypeScript function, and Slice Cloud serves it over HTTP and as a tool on your own
hosted MCP server. The free account takes one email, no card:

```sh
npm i -g @slicevm/cli
slice init my-tools --template=cloud && cd my-tools
slice cloud signup        # opens the browser; already have an account? slice cloud login
slice cloud deploy
```

The template holds one function and one MCP server that lists it as a tool. `deploy` bundles
the function with its npm imports, checks that it compiles and runs, and publishes the function
and the server. Then:

```sh
slice cloud fn invoke sales_chart --input '{"region":"emea","amounts":[120,240]}'
slice cloud mcp list      # your server's URL, for any MCP client
```

Change the code, run `slice cloud deploy` again, and every agent using the server gets the
new version. In CI, use a deploy-only key: `slice cloud keys create ci --deploy`. Everything
else (`slice.toml`, local testing, rollbacks, keys): [Slice Cloud from the
CLI][slicevm-docs-cloud-cli].

Hosted, the sandbox and your functions are one MCP endpoint away:

```sh
claude mcp add --transport http slice https://api.slicevm.com/mcp \
  --header "Authorization: Bearer $SLICE_API_KEY"
```

Clients that sign in (claude.ai, Claude Desktop connectors) connect with OAuth instead, with
no key in a file: [MCP docs][slicevm-docs-cloud-mcp].

## Quick start for apps and agent frameworks

### For apps: the SDK

```sh
npm i @slicevm/sdk
npm i -D @slicevm/cli   # only needed to run locally
```

```ts
import { createSlice } from "@slicevm/sdk";

const slice = createSlice(); // Slice Cloud if SLICE_API_KEY is set, otherwise local

// A pricing rule written by a customer, run against one order
const rule = "order.items.reduce((sum, i) => sum + i.price * i.qty, 0) * 1.2";
const order = { items: [{ price: 10, qty: 3 }] };

const res = await slice.evalSandbox(
  `const order = ${JSON.stringify(order)}; console.log("items:", order.items.length); ${rule}`,
  { timeoutMs: 1000, auditEgress: [process.env.STRIPE_SECRET_KEY ?? ""] },
);

console.log(res.ok, res.result, res.stdout); // true 36 [ 'items: 1' ]
await slice.close();
```

When the code misbehaves you get a result, not a crash:

```ts
// A regular expression that would backtrack for minutes
const bad = await slice.evalSandbox("/^(a+)+$/.test('a'.repeat(32) + 'b')", { timeoutMs: 300 });
console.log(bad.ok, bad.violation); // false, a WallClockExceeded trap after 300 ms
```

Options, errors, retries and local-mode details: [`@slicevm/sdk`](packages/sdk) and the
[SDK docs][slicevm-docs-cloud-sdk].

### For AI SDK agents: the code execution tool

```sh
npm i @slicevm/ai-sdk ai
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
```

Limits, network grants, files and images back to the model: [`@slicevm/ai-sdk`](packages/ai-sdk).

### For LangChain.js agents: the SliceSandbox tool

```sh
npm i @slicevm/langchain @langchain/core langchain
```

```ts
import { createAgent } from "langchain";
import { SliceSandbox } from "@slicevm/langchain";

const agent = createAgent({
  model: "anthropic:claude-sonnet-5-5",
  tools: [new SliceSandbox()],
});
```

Options and the full result (files included) as the ToolMessage artifact: [`@slicevm/langchain`](packages/langchain).

### For Mastra agents: the executeCode tool

```sh
npm i @slicevm/mastra @mastra/core zod
```

```ts
import { Agent } from "@mastra/core/agent";
import { executeCode } from "@slicevm/mastra";

const agent = new Agent({
  id: "analyst",
  name: "Analyst",
  instructions: "Use the executeCode tool for calculations.",
  model: "openai/gpt-5-mini",
  tools: { executeCode: executeCode() },
});
```

Options, files and why it is a tool rather than a workspace sandbox: [`@slicevm/mastra`](packages/mastra).

### For running TypeScript locally: the CLI

```sh
npx @slicevm/cli run app.ts           # run a script
npx @slicevm/cli pack . app.cas       # precompile a project into a .cas bundle
npm i -D @slicevm/cli && npx slice doctor
```

See [`@slicevm/cli`](packages/cli) and the [runtime handbook][slicevm-docs-general].

## Local or Slice Cloud

| | Local (free) | [Slice Cloud](https://slicevm.com/pricing/) |
| :--- | :--- | :--- |
| Account | None | Free account from `slice cloud signup` or the [console][slicevm-console], no card |
| Where code runs | Your machine | Fresh isolate on Slice servers |
| Sandbox, limits, egress audit | Yes | Yes |
| Deployed, versioned functions | No | Yes, from `slice cloud deploy` or the console; callable over HTTP and as MCP tools |
| Your own hosted MCP servers | No | Yes, declared in `slice.toml` or composed in the console |
| Precompiled `.cas` bundles | Yes | Paid plans |
| Call log, usage and key management | No | Yes |

Slice Cloud has a **free plan with 25,000 runs a month**, no card required. Pro is $9.99 a
month for 1,000,000 runs, Growth is $49.99 for 6,000,000 and Scale is $89.99 for
20,000,000. Every plan covers the Sandbox,
Functions and the hosted MCP server. Details on [Plans and limits][slicevm-docs-cloud-plans].

## Supported platforms

| Platform | Binary package |
| :--- | :--- |
| Linux x64 (glibc 2.35 or later) | `@slicevm/cli-linux-x64-gnu` |
| Linux arm64 (glibc 2.35 or later) | `@slicevm/cli-linux-arm64-gnu` |
| macOS Apple Silicon | `@slicevm/cli-darwin-arm64` |
| macOS Intel | `@slicevm/cli-darwin-x64` |
| Windows x64 | `@slicevm/cli-win32-x64-msvc` |
| Windows arm64 | `@slicevm/cli-win32-arm64-msvc` |

The right binary is installed automatically. The binaries are the runtime's own release
binaries, checked against their build attestations before they are packaged. Alpine (musl) is
not supported yet; use a glibc image such as `node:22-bookworm-slim`. Slice Cloud mode works anywhere Node.js 18+ runs (the
AI SDK and Mastra tools need Node.js 22, LangChain 20).
`@slicevm/cli` and the platform packages share the runtime version printed by `slice --version`;
the libraries have their own patch version on the same release line ([RELEASING.md](RELEASING.md)).
All are published from GitHub Actions with npm provenance.

## Documentation

- [Sandbox][slicevm-docs-cloud-sandbox]: options, limits and the security model
- [SDK](https://slicevm.com/docs/cloud/sdk/) and [HTTP API](https://slicevm.com/docs/cloud/api/)
- [MCP server](https://slicevm.com/docs/cloud/mcp/) and [Functions](https://slicevm.com/docs/cloud/functions/)
- [Slice Cloud from the CLI][slicevm-docs-cloud-cli]: sign up, deploy, keys and CI
- [Runtime handbook](https://slicevm.com/docs/general/) and [benchmarks](https://slicevm.com/docs/general/benchmarks-testing-and-docker-suite/)
- [Python SDK](https://slicevm.com/docs/cloud/python/) ([slicevm/sdk-python](https://github.com/slicevm/sdk-python))

Questions and bug reports: [open an issue](https://github.com/slicevm/sdk/issues). Problems in
the runtime itself belong in [slicevm/slice](https://github.com/slicevm/slice/issues).

## Development

Clone the runtime next to this repository so tests can find a local build:

```text
<root>/slice        https://github.com/slicevm/slice   (cargo build --release)
<root>/sdk          this repository
```

```sh
npm ci
npm run build
npm test                                   # local-mode tests skip without a binary
SLICE_TEST_BINARY=/path/to/slice npm test  # or point at any slice binary
SLICE_BINARY_PATH=../slice/target/release/slice npx slice --help
```

The AI SDK, LangChain and Mastra local tests need `SLICE_TEST_BINARY` even with the sibling build.

Text files must be plain ASCII (the micro sign in "µs" is allowed): `npm run check:text`.
Releases: see [RELEASING.md](RELEASING.md).

## License

[MIT](LICENSE)

[slicevm-console]: https://slicevm.com/console/
[slicevm-docs-cloud-cli]: https://slicevm.com/docs/cloud/cli/
[slicevm-docs-cloud-mcp]: https://slicevm.com/docs/cloud/mcp/
[slicevm-docs-cloud-plans]: https://slicevm.com/docs/cloud/plans/
[slicevm-docs-cloud-sandbox]: https://slicevm.com/docs/cloud/sandbox/
[slicevm-docs-cloud-sdk]: https://slicevm.com/docs/cloud/sdk/
[slicevm-docs-general]: https://slicevm.com/docs/general/
