# @slicevm/cli

The [Slice](https://slicevm.com) JS/TS microVM runtime and the `slice cloud` commands, as one
command, `slice`. No Rust toolchain needed: the right prebuilt binary is pulled in through
`optionalDependencies`, the same way `esbuild` and `@biomejs/biome` ship.

## Publish a tool for your AI in four commands

```sh
npm i -g @slicevm/cli
slice init my-tools --template=cloud && cd my-tools
slice cloud signup        # free account, no card; opens the browser (slice cloud login if you have one)
slice cloud deploy
```

Your TypeScript function is now live on Slice Cloud, over HTTP and as a tool on your own
hosted MCP server. Run it, see its runs, and find the server's URL for any MCP client:

```sh
slice cloud fn invoke sales_chart --input '{"region":"emea","amounts":[120,240]}'
slice cloud fn runs sales_chart
slice cloud mcp list
```

| Command | What it does |
| :--- | :--- |
| `slice cloud signup`, `login`, `logout`, `whoami` | Account and sign-in (browser, or a device code over SSH with `--device`) |
| `slice cloud deploy [--dry-run] [--prune]` | Bundle and publish every function and MCP server in `slice.toml` |
| `slice cloud fn list\|show\|versions\|rollback\|invoke\|runs\|schema` | Functions, including `invoke --local` to run one exactly as the cloud would |
| `slice cloud mcp list\|show\|create\|update\|delete\|proxy` | Hosted MCP servers, and a stdio bridge for clients that only start commands |
| `slice cloud keys list\|create\|revoke` | Scoped API keys, for example `keys create ci --deploy` for CI |

Full guide: [Slice Cloud from the CLI][slicevm-docs-cloud-cli].

## Run TypeScript locally

```sh
npx @slicevm/cli --version
npx @slicevm/cli run app.ts
npm i -D @slicevm/cli && npx slice doctor
```

With `npx`, use the package name: `npx @slicevm/cli <args>`.

## Commands

| Command | What it does |
| :--- | :--- |
| `slice run <file\|dir\|.cas>` | Run a script, folder app or bundle |
| `slice test [target]` | Run `slice:test` tests, each with its file system and KV rolled back afterwards |
| `slice check <target>` | Syntax-check TypeScript or JavaScript without running it |
| `slice pack <input> <out.cas>` | Precompile a file or folder app into a `.cas` bundle |
| `slice compile <input> -o <bin>` | Build a standalone executable |
| `slice serve [target]` | Serve a WinterTC `fetch` handler over HTTP |
| `slice mcp` | The MCP server behind [`@slicevm/mcp`](https://www.npmjs.com/package/@slicevm/mcp); `--functions` serves your `slice.toml` functions as local tools |
| `slice init <dir> --template=cloud` | A Slice Cloud project: one function, one MCP server, a test |
| `slice cloud ...` | Slice Cloud from the terminal (above) |
| `slice doctor`, `slice verify-security` | Check the host, and run the 6 containment checks (prototype pollution, file, network, env, fuel, tamper-proof `Slice` bridges) |

Nothing is allowed by default. Grant access per run with `--allow-read`, `--allow-write`,
`--virtual-mount`, `--allow-net`, `--allow-env`, `--allow-exec` and `--allow-ext`, and set
limits with `--fuel` and `--memory`. Mocks (`Slice.mockFetch`, `Slice.mockWebSocket`,
`Slice.mockSocket`) need no network grant, so `slice test` works offline. Full reference:
[runtime handbook][slicevm-docs-general-getting-started-and-cli].

## Update

```sh
slice upgrade
```

For a global npm install, `slice upgrade` runs `npm i -g @slicevm/cli@latest`. With `npx`, the
newest version is fetched on the next run. `slice` also prints a notice when a newer version is
out.

## Supported platforms

| Target | os / cpu / libc | Package |
| :--- | :--- | :--- |
| `linux-x64-gnu` | linux / x64 / glibc | `@slicevm/cli-linux-x64-gnu` |
| `linux-arm64-gnu` | linux / arm64 / glibc | `@slicevm/cli-linux-arm64-gnu` |
| `darwin-arm64` | darwin / arm64 | `@slicevm/cli-darwin-arm64` |
| `darwin-x64` | darwin / x64 | `@slicevm/cli-darwin-x64` |
| `win32-x64-msvc` | win32 / x64 | `@slicevm/cli-win32-x64-msvc` |
| `win32-arm64-msvc` | win32 / arm64 | `@slicevm/cli-win32-arm64-msvc` |

The Linux binaries need glibc 2.35 or later (Ubuntu 22.04, Debian 12). Each binary is the
runtime's own release binary, checked against its build attestation before it is packaged.
musl-based Linux (Alpine) is not supported yet; use a glibc image such as
`node:22-bookworm-slim`. On an unsupported host the wrapper exits with code 1
and prints the list above.

## Using your own binary

Set `SLICE_BINARY_PATH` to a `slice` binary (for example one built with
`cargo build --release`). It takes precedence over the platform packages.

## Programmatic API

```js
const { binaryPath, runBinary } = require("@slicevm/cli");
// or: import { binaryPath } from "@slicevm/cli";

const bin = binaryPath(); // absolute path, honors SLICE_BINARY_PATH, throws a helpful Error otherwise
```

- `binaryPath(): string` - resolve the native binary.
- `runBinary(args, { env? })` - spawn it with inherited stdio, forward SIGINT/SIGTERM/SIGHUP, and exit with the child's code.
- `supportedTargets()`, `currentTarget()`, `detectLibc()` - platform introspection.

`@slicevm/mcp` and `@slicevm/sdk` reuse this resolver.

## Troubleshooting

- "platform package ... is not installed": you installed with `--no-optional` /
  `--omit=optional`, or the lockfile was created on another OS with a package
  manager that prunes foreign optional dependencies. Reinstall on the target OS.
- Docker: run `npm ci` inside the image, not on the host.

## License

MIT

[slicevm-docs-cloud-cli]: https://slicevm.com/docs/cloud/cli/
[slicevm-docs-general-getting-started-and-cli]: https://slicevm.com/docs/general/getting-started-and-cli/
