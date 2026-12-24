# @slicevm/sdk

One TypeScript API for running untrusted JS/TS in a [Slice](https://slicevm.com)
sandbox, locally during development and on `https://api.slicevm.com` in
production. Zero runtime dependencies, ESM, Node.js 18+.

```sh
npm i @slicevm/sdk
npm i -D @slicevm/cli   # only needed for local mode
```

```ts
import { createSlice, SliceApiError } from "@slicevm/sdk";

const slice = createSlice(); // remote if SLICE_API_KEY is set, else local

try {
  const res = await slice.evalSandbox("const x: number = 21 * 2; console.log(x); x", {
    fuel: 1_000_000,
    memoryKb: 4096,
    auditEgress: [process.env.STRIPE_SECRET_KEY!],
  });
  console.log(res.ok, res.result, res.stdout, res.telemetry.vmExecUs);
  if (res.violation) console.warn("sandbox trapped:", res.violation);
} catch (err) {
  if (err instanceof SliceApiError && err.code === "quota_exceeded") {
    // upgrade plan
  }
  throw err;
} finally {
  await slice.close();
}
```

Functions you deploy with [`slice cloud deploy`](https://slicevm.com/docs/cloud/cli/) or the
console are one call away: `await slice.functions.invoke("sales_chart", { region: "emea", amounts: [120, 240] })`.

## Mode selection

`createSlice({ apiKey?, baseUrl?, local?, binaryPath?, localArgs?, timeoutMs? })`

1. `local: true` always uses local mode.
2. Otherwise, remote mode when `apiKey` or `process.env.SLICE_API_KEY` is set.
3. Otherwise, local mode.

`client.mode` tells you which one was chosen.

## API

- `evalSandbox(code, options?)` returns `SandboxResult` plus `requestId` and
  `serverTiming`. Options are the contract's `SandboxEvalOptions`
  (`fuel`, `memoryKb`, `timeoutMs`, `allowNet`, `auditEgress`,
  `deterministicSeed`, `checkpoints`, `artifacts`, `secrets`) plus `casDigest` and, in local
  mode, `hostCalls` (see [Host calls](#host-calls-local-mode)). On Slice Cloud a run
  that asks for nothing gets the plan maximum, and `limits` reports the fuel,
  memory and time it got, plus `limits.artifacts` with the caps on returned files
  (`maxFiles`, `maxFileBytes`, `maxTotalBytes`) when `/artifacts` is on. A request above the plan is reduced to it, and
  `limitsCapped` lists what you asked for (`{ memoryKb: 131072 }`); it is
  absent when nothing was reduced. `deniedCapabilities` lists every refused
  network, file, subprocess or environment attempt, including ones the code
  caught. Refusals throw a catchable error with `e.code` (`ERR_SLICE_NET_DENIED`
  and so on) and the message `OCap Violation: lacks <kind> authority for <target>`. Local mode returns the same shape: objects as data, `null` as the
  result of a trapped run, and violations with the same class prefix
  (`CpuFuelExhausted: ...`).
- `result.artifacts` lists the files the code wrote under `/artifacts` (see
  [Artifacts](#artifacts)).
- `uploadCas(bytes)` uploads a `.cas` bundle from `slice pack` (remote only,
  paid plans) and returns `{ casDigest, bytes, modules }`.
- `functions.invoke(name, input?, { artifacts? })` runs a function deployed in
  the [console](https://slicevm.com/console/) and returns the eval result plus
  `function: { name, version }` (remote only, console keys with
  `functions:invoke` or `functions:invoke:<name>`).
- `functions.runs(name, { limit?, before?, status?, via? })` reads the
  function's run log (30 days, newest first) as `{ runs, next, retentionDays,
  logInputs }`; pass `next` as `before` for the next page. `via` is `all`,
  `http`, `console`, `schedule`, `mcp` or `script`. Needs a key with
  `runs:read` ("Read run logs and artifacts" in the console). Not charged.
- `close()` stops the local child process. Safe to call more than once.
- `parseServerTiming(header)` parses a `Server-Timing` header into
  `{ name, dur?, desc? }[]` (`dur` in milliseconds, per the W3C spec).

### Artifacts

Code can write files under `/artifacts` with plain `node:fs` (a chart, a CSV, a
log), and they come back with the result, in both modes, with the same names,
sizes, types and hashes:

```ts
import { createSlice, artifactText, saveArtifacts } from "@slicevm/sdk";

const slice = createSlice();
const res = await slice.evalSandbox(`
  const fs = require("node:fs");
  fs.writeFileSync("/artifacts/report.csv", "region,total\\nus,42\\n");
  "done";
`);
// [{ name: "report.csv", size: 19, contentType: "text/csv", sha256: "...", data: "<base64>" }]
console.log(res.artifacts);
console.log(artifactText(res.artifacts![0]));
await saveArtifacts(res, "./out"); // writes ./out/report.csv
```

- `/artifacts` starts empty in every run and shows only what the run wrote
  there, never a real directory on the machine. Every other path stays refused.
- Files are returned whatever the outcome, so a log written before a run ran out
  of fuel still comes back.
- A file that holds an `auditEgress` secret is dropped, listed in
  `skippedArtifacts` with reason `auditedSecret` and named in
  `deniedCapabilities` as `artifact:<name>`. Symlinks are never followed.
- Caps per run on Slice Cloud: Free 20 files, 2 MB each, 4 MB in total; Pro 50,
  8 MB, 16 MB; Growth 100, 12 MB, 24 MB; Scale 200, 16 MB, 32 MB. Locally the runtime's caps apply (64
  files, 4 MB each, 16 MB). They apply when a file is written: a write past a
  cap, or past the run's memory limit (files count against it), throws an error
  with `code` `ENOSPC` that the code can catch, and is listed in
  `deniedCapabilities` (for example `artifact:ENOSPC (count 20 >= 20)`). Files
  written before it still come back.
- `artifacts: false` (or `"none"`) turns it off for a call: `/artifacts` is
  then refused like any other path.
- Helpers: `artifactBytes(a)` (Uint8Array), `artifactText(a)` (UTF-8) and
  `saveArtifacts(result, dir)`, which refuses names that would escape `dir`.

#### Kept artifacts (Slice Cloud)

With a console key, files are also kept for a while (Free 1 day, Pro 7,
Growth 14, Scale 30) and each entry carries `id`, `url` (a signed link valid 15 minutes),
`urlExpiresAt` and `expiresAt`. `artifacts: "inline"` returns them without
keeping, `"store"` fails the call when they cannot be kept, and
`artifactsNotKept` says why files came back inline only (for example `quota`).
Later, by run id (the call's `requestId`) or artifact id:

```ts
const res = await slice.evalSandbox(code);
const files = await slice.artifacts.listRun(res.requestId!);
const png = await slice.artifacts.download(files[0].id); // Uint8Array
const { artifacts, nextBefore } = await slice.artifacts.list({ limit: 20 });
await slice.artifacts.deleteRun(res.requestId!);
```

Listing and downloading need `artifacts:read`, deleting `artifacts:delete`
(full access has both). `download` follows the API's redirect to the signed
storage link without sending your key there. None of these calls is charged.

#### Secrets (Slice Cloud)

Account secrets are API keys and tokens that your functions use without the value
being in their code. Each secret has a name, the exact hosts its value may be sent
to, and a mode. In `egress` mode (the default) the code sees a stand-in and the
value is sent only on requests to those hosts. In `code` mode the code reads the
value itself; it can still only be sent to those hosts. A function binds secrets by
name in its settings and reads them as `process.env.NAME`.

```ts
await slice.secrets.set("OPENAI_API_KEY", { value: process.env.OPENAI_API_KEY!, hosts: ["api.openai.com"] });
await slice.secrets.set("OPENAI_API_KEY", { hosts: ["api.openai.com", "eu.api.openai.com"] }); // keeps the value
const { secrets, limit } = await slice.secrets.list(); // names, hosts, modes, usedBy, lastUsedAt
await slice.secrets.delete("OPENAI_API_KEY"); // 409 in_use while a function uses it; { force: true } deletes anyway
```

`set` seals the value on your machine to Slice Cloud's key before it is sent, so
only the machines that run your functions can open it, and no call ever returns
it. A new secret needs `value` and `hosts`; a change keeps whatever it leaves out.
Values are at most 4096 bytes. Listing needs `account:read`, `set` and `delete`
need `secrets:write` (full access has both). None of these calls is charged.

Code you run with `evalSandbox` can use secrets too (0.18.2 and later): name them in
`secrets`, and add their hosts to `allowNet`. The key needs `secrets:use`, or
`secrets:use:<NAME>` for each name (in the console: Sandbox eval only, then a choice
under Secrets); full access has both.

```ts
const res = await slice.evalSandbox(
  `const r = await fetch("https://api.openai.com/v1/models", {
     headers: { authorization: "Bearer " + process.env.OPENAI_API_KEY },
   });
   r.status`,
  { allowNet: ["api.openai.com"], secrets: ["OPENAI_API_KEY"] },
);
```

The code holds a stand-in, so an agent that wrote it never sees the key. A name the
key may not use is `forbidden`, and one the account lacks is `secret_missing`.

#### Schedules (Slice Cloud)

A schedule runs a function on a cron, in UTC, with a fixed input (0.18.3 and
later). Each run is an ordinary run of the function's live version: it counts
toward your monthly runs and shows in the run log with `via: "schedule"`.

```ts
const s = await slice.schedules.create("report", { cron: "0 9 * * MON-FRI", input: { team: "sales" } });
console.log(s.description, s.next); // "every Monday to Friday at 09:00 UTC", the next three runs
const { schedules, limits } = await slice.schedules.list("report"); // or list() for the whole account
await slice.schedules.update(s.id, { enabled: false }); // also cron, input, pauseAfter
await slice.schedules.preview("*/15 * * * *"); // { valid, description, next, allowed, ... }; not stored
await slice.schedules.delete(s.id);
const { runs } = await slice.functions.runs("report", { via: "schedule" });
```

The cron has five fields (minute, hour, day of month, month, day of week) and
takes `*`, ranges, lists, steps, names (`MON`, `JAN`) and `@hourly`, `@daily`,
`@weekly`, `@monthly`. A schedule turns itself off after `pauseAfter` failed runs
in a row (3 by default, 0 never) with `pausedReason: "failures"`; `update(id,
{ enabled: true })` turns it back on and clears the count. Plans: Free 1 schedule
at most hourly, Pro 5 every 5 minutes, Growth 20 and Scale 50 every minute; past a
limit the call fails with `limit`. Listing and `preview` need `account:read`, the
rest `functions:write`. None of these calls is charged.

In the function, a scheduled run gets the fixed input and `ctx.schedule` with the
schedule's `id` and the slot's time `at`, a good idempotency key:

```ts
import type { FunctionContext } from "@slicevm/sdk";

export default async function (input: { team: string }, ctx: FunctionContext) {
  const day = ctx.schedule?.at.slice(0, 10); // undefined when called any other way
  return { team: input.team, day };
}
```

A sandbox violation (fuel, memory, OCap, egress DLP) is not an exception: you get
`ok: false` and `violation` set, exactly like the HTTP API's `200` response.

### Errors

Every failure is a `SliceApiError` with `code`, `status`, and `requestId`.
API codes follow the contract: `bad_request`, `unauthorized`, `forbidden`,
`payload_too_large`, `rate_limited`, `quota_exceeded`, `overloaded`,
`not_found`, `internal`, for secrets and schedules `conflict`, `in_use`, `limit`,
`no_plan`, `stale_key`, `unknown_secret`, `secret_missing` (a run that names a
secret the account does not have), `secrets_unavailable` and `secrets_unconfigured`.
The client adds `timeout`, `network_error`,
`local_runtime_error`, and `unsupported` (with `status` 0).

Remote mode retries `503 overloaded` up to 3 times and `429 rate_limited` (burst
limit, or the key's runs in flight are all taken) up to 8 times, with exponential
backoff (200, 400, 800 ms plus jitter, capped at 5 s) or `Retry-After` when sent.
`quota_exceeded` and other errors are not retried.

## Inside the sandbox

What evaluated code can use, in both modes (runtime 0.18.0):

- **Modules**: Node built-ins (`node:crypto`, `node:zlib`, `node:buffer`, `node:util`,
  `node:events`, `node:stream` and others) and Web APIs (`fetch`, `URL`, `TextEncoder`,
  `crypto.subtle`). There are no npm packages: `import("lodash")` rejects with
  `ERR_MODULE_NOT_FOUND` and `require("lodash")` throws `MODULE_NOT_FOUND`. Bundle
  dependencies into a `.cas` with `slice pack` and pass `casDigest` (Slice Cloud, paid
  plans) instead.
- **Result**: the value of a top-level `return` or of the last statement, including `if`,
  `try` and loops, with or without top-level `await`.
- **Refusals**: a refused network, file, subprocess or environment call throws an error
  with `e.code` (`ERR_SLICE_NET_DENIED` and so on) that the code can catch, and it is
  listed in `deniedCapabilities` either way.
- **Environment**: `env("NODE_ENV")` and `process.env.NODE_ENV` return `"production"`;
  `env()` without a string key throws a `TypeError`. Every other key is refused (Slice
  Cloud grants none; locally only what `localArgs: ["--allow-env=<key>"]` allows).
- **Mocks**: `Slice.mockFetch(method, url, response)` (also `Slice.mockWebSocket` and
  `Slice.mockSocket`) answers without any network grant, so code that calls an API can be
  tested offline.
- **Nested sandboxes**: `Slice.evalSandbox(code, options)` runs code in a child sandbox
  that can only have less authority. A child without its own `fuel` may use everything
  except a small reserve (a quarter of what is left, at most 64,000 fuel), so a runaway child
  returns `ok: false` and the parent can still report it. Give the child its own `fuel` when
  the parent has more work to do afterwards. The child's refusals show up in the parent's
  `deniedCapabilities`, prefixed `evalSandbox:`.
- **State within a run**: `Slice.kv` stores strings (`set("n", 1)` reads back as `"1"`),
  so store JSON or use `Slice.kv.incr` for counters. `Slice.checkpoint()` and
  `Slice.restore(id)` roll back `Slice.kv` and the virtual file system, not variables.
- **Tamper resistance**: `Slice`, `Slice.kv` and the runtime's internal bridges are frozen;
  code cannot replace them.
- **Host calls**: `Slice.hostCall(name, payload)` reaches a function of your program in
  local mode only (see [Host calls](#host-calls-local-mode)). Slice Cloud refuses it.

## Remote mode

Calls `POST {baseUrl}/v1/sandbox/eval` and `POST {baseUrl}/v1/cas/upload`
with `Authorization: Bearer <apiKey>`. `baseUrl` defaults to
`https://api.slicevm.com`. Uses the global `fetch`.

## Local mode

Spawns one long-lived `slice mcp` process per client, performs the MCP
`initialize` handshake, and multiplexes concurrent calls by JSON-RPC id. The
binary is found in this order: `binaryPath` option, `SLICE_BINARY_PATH`, the
`@slicevm/cli` package. The child does not keep your process alive when idle and is
killed when your process exits; call `close()` for a graceful shutdown.

Local mode requires the `slice` binary 0.15 or newer (the client passes
`--artifacts-dir` to a temporary directory it removes on `close()`). Every call sends the
Free plan's caps (25,000,000 fuel, 8,192 KB) unless you pass your own, and the
server is started with a fuel ceiling of 200,000,000 so Scale-sized budgets
work; your own `localArgs` flags take precedence.

Differences from the hosted API:

| Field or option | Local behavior |
| :--- | :--- |
| `telemetry` | Measured by the runtime; `casMmapUs` is `0` and `mpkDomain` is `"none"` |
| `serverTiming` | Always `[]` |
| `allowNet` | Honored per call, but only for hosts the server also allows: start it with `localArgs: ["--allow-net=<host>"]` |
| Private networks | As on the hosted API, a granted name that resolves to a loopback, private or link-local address is refused (`ERR_SLICE_NET_DENIED`, runtime 0.14.7). To reach local services from a trusted script, add `localArgs: ["--allow-private-networks"]`; cloud metadata addresses stay blocked |
| `auditEgress`, `deterministicSeed`, `checkpoints` | Same as the hosted API |
| `exitCode` | Same as the hosted API (runtime 0.14 or newer) |
| `artifacts` | Same shape as the hosted API; the runtime's own caps apply. Two concurrent calls on one client that write the same artifact name can make one of them fail with `local_runtime_error` |
| `Slice.kv` | Shared by all calls of one client (the hosted API starts every run empty) |
| `casDigest`, `uploadCas` | Throw `unsupported` |
| `secrets` | Throws `unsupported`; use `slice run --env-file=.env --secret=NAME@host` |
| `hostCalls` | Local only (runtime 0.18.2); Slice Cloud throws `unsupported` |

### Host calls (local mode)

With runtime 0.18.2 or newer, the code can call functions of your program by name, for
example to reach your tools while the sandbox has no network access at all:

```ts
const slice = createSlice({ local: true });
const res = await slice.evalSandbox(
  `const hits = await Slice.hostCall("search", { q: "slice" });
   return hits.length;`,
  {
    hostCalls: {
      search: async (payload) => {
        const { q } = payload as { q: string }; // Untrusted: validate before use.
        return searchIndex(q);
      },
    },
  },
);
```

- The call travels over the `slice mcp` stdio pipe; no host or port is opened, so
  `allowNet` can stay empty.
- Only the names you pass are callable. Any other name, and every name in a call without
  `hostCalls`, is refused inside the sandbox with `ERR_SLICE_EXT_DENIED` and listed in
  `deniedCapabilities`.
- `payload` is whatever JSON the code sent (`null` for none). It comes from the code you are
  sandboxing, so validate it like any other untrusted input. The second argument is
  `{ name }`.
- The handler's return value, awaited, goes back to the code as JSON (`undefined` becomes
  `null`). A value that is not JSON (a `BigInt`, a cycle) and a thrown error reject the code's
  `Slice.hostCall` with an `Error` carrying the message, so keep secrets out of error
  messages.
- Calls run one at a time, also under `Promise.all`. The payload may be up to 1 MiB and the
  result up to 2 MiB.
- Time spent in a handler does not count against the run's own `timeoutMs` or fuel; the
  client's `timeoutMs` (default 30,000) bounds the whole run. A handler that never settles
  ends the call with a `timeout` error and the `slice mcp` process is restarted.
- Not with `deterministicSeed` (throws `unsupported`): the runtime refuses host calls in
  deterministic runs. Nested `Slice.evalSandbox` children cannot use them.

## License

MIT
