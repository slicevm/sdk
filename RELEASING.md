# Releasing

The packages form two version groups that share a release line (major.minor, for example
`0.15`). Publishing runs only in GitHub Actions, through npm trusted publishing with provenance.

| Group | Packages | Version |
| :--- | :--- | :--- |
| runtime | `@slicevm/cli` and every `@slicevm/cli-<target>` | Always the runtime version printed by `slice --version` |
| libs | `@slicevm/sdk`, `@slicevm/mcp`, `@slicevm/ai-sdk`, `@slicevm/langchain`, `@slicevm/mastra`, `packages/mcp/server.json` | Their own patch version on the runtime's line |

So a documentation or SDK fix ships as libs `0.15.4` without a runtime release, and runtime
`0.15.5` ships without touching the libraries. The libraries depend on the runtime through a
range: `@slicevm/mcp` on `@slicevm/cli` and the optional peer of `@slicevm/sdk` are
`^<runtime version when libs were last set>` (for 0.x, `^0.15.3` means at least 0.15.3 and below
0.16.0), and the integration packages depend on `@slicevm/sdk` with `^<libs version>`. The lower
bound is the oldest runtime the libraries were tested with; `ci` also tests the newest runtime
release on the line.

## How the packages fit together

```text
packages/platforms.json           single manifest of targets (edit here only)
        |
        | npm run npm:generate
        v
packages/cli-<target>/            generated; os/cpu/libc fields; bin/ gets the binary at release time
packages/cli/                     optionalDependencies on every cli-* at the exact same (runtime) version
        lib/index.js              binaryPath(): SLICE_BINARY_PATH, else require.resolve of the matching cli-*
packages/mcp/                     local: execs `slice mcp`, implements --audit-egress=auto by reading .env;
                                  cloud (SLICE_API_KEY set): stdio bridge to https://api.slicevm.com/mcp
packages/sdk/                     zero runtime deps; local mode spawns `slice mcp`, remote mode calls api.slicevm.com
packages/ai-sdk/                  AI SDK tool (executeCode) on @slicevm/sdk ^<libs version>; peer ai ^7
packages/langchain/               LangChain.js tool (SliceSandbox) on @slicevm/sdk ^<libs version>; peer @langchain/core ^1
packages/mastra/                  Mastra tool (executeCode) on @slicevm/sdk ^<libs version>; peers @mastra/core ^1, zod
```

The `cli-*` packages are deliberately not npm workspaces: their `os`/`cpu` fields would make
`npm install` fail on every other platform.

The binaries are not compiled here: they are the runtime's GitHub release assets
(slicevm/slice, tag `v<version>`), named by `asset` in `packages/platforms.json`.
`scripts/npm/fetch-runtime-assets.sh` downloads each one and checks its SHA-256, its build
attestation (`gh attestation verify`, signed by slicevm/slice's `release.yml` at that tag) and,
on Linux, that it needs no glibc newer than `glibc` (2.35). `ci` uses the same checks for the
linux x64 binary it tests with.

To add a target the runtime releases: add one line to `packages/platforms.json` (with its
`asset`), run `npm run npm:generate`, add an entry to the `check` matrix in
`.github/workflows/release.yml` and a runner in `.github/workflows/published-smoke.yml`, and
publish the new package's first version by hand before the release (see "npm setup").

## Release

The release workflow takes no version: it publishes the versions committed on `main` and skips
any that are already on npm. When the runtime group's version (`packages/cli/package.json`) is not
on npm yet, it packages that runtime release's binaries for every target; otherwise it packages
no binaries and tests the libraries against the published runtime release. So the version bump comes first,
through a pull request (`main` accepts no direct pushes). `npm run npm:check-versions` checks both
groups, the shared line and the ranges; `ci` runs it.

**Libraries only** (a fix in the SDK, MCP bridge, integrations or their READMEs):

1. On a branch, `npm run npm:version -- libs 0.15.4 && npm install`, then open the pull request.
   The command also sets the `@slicevm/cli` range to `^<current runtime version>`.
2. Merge once `ci` passes, then run the release (below). Only the five libraries
   are packed and published, and the MCP Registry entry follows.

**New runtime** (after the runtime is tagged and released, for example `v0.15.5`):

1. On a branch, `npm run npm:version -- runtime 0.15.5 && npm run npm:generate && npm install`.
   Add `npm run npm:version -- libs <version>` when the libraries change too or need the new
   runtime (that raises their range's lower bound to `^0.15.5`). A new line (`0.16.0`) always
   needs both; the script says so. `ci` downloads the runtime release that matches the new
   version, so the local-mode tests run against it. The lockfile does not list the platform
   packages of an unpublished version; that is expected (they are optional, and the tests use
   the runtime binary directly).
2. Merge once `ci` passes, then run the release (below).
3. After the release, refresh the lockfile in the next pull request (`npm install` lists the
   newly published platform packages). Until then `npm ci` rejects the lockfile, and
   `scripts/npm/ci-install.sh` falls back to `npm install` with a warning, only for that case.

**Running the release**

1. Actions, `release`, Run workflow on `main`. The `version` job checks the committed versions
   and that the runtime tag exists, and decides whether the runtime packages need building;
   `fetch` downloads and checks the runtime release assets; `check` runs each binary on a
   runner of its own platform (`--version` and a small `slice run`); `verify` stages, tests and packs. Only then does the `publish` job
   wait for approval of the `npm` environment (Review deployments): check that `verify` passed
   and approve. Rejecting it ends the run with nothing published. `publish` publishes exactly
   the tarballs `verify` tested, each at its own version; versions already on npm are skipped,
   so a failed run can be re-run. `dry_run=true` stops after `verify` without asking for
   approval; use it only to test workflow changes.
2. Smoke test on each OS:
   ```sh
   npx @slicevm/cli@0.15.3 --version
   npx -y @slicevm/mcp@0.15.4 --smoke-test --local
   # cloud mode (0.14.1 and later), with a key that has the sandbox:eval scope:
   SLICE_API_KEY=<key> npx -y @slicevm/mcp@0.15.4 --smoke-test
   ```
   Pass `--local` explicitly: with `SLICE_API_KEY` in the shell, `--smoke-test` tests cloud mode instead.
   Or run the `published-smoke` workflow, which takes the runtime and libs versions separately.
3. MCP Registry: the release's `registry` job lists the new `@slicevm/mcp` version. npm can take
   several minutes to serve a new version, so the job first waits for npm (up to 15 minutes),
   then publishes. If it still fails, list the version without rebuilding anything: open the
   release run and use "Re-run failed jobs" (only `registry` runs again), or run the
   `mcp-registry` workflow on `main` (it publishes the version in `packages/mcp/server.json`).
   The entry also lists `slicevm-mcp` from PyPI (released from slicevm/sdk-python). Its version in
   server.json is set by hand and kept by `npm:version` (an older line is fine; raise it after the
   PyPI release, and it is listed with the next npm libs release). The registry accepts
   only a PyPI version whose description contains `mcp-name: io.github.slicevm/mcp` (0.17.1 and
   later), and the `registry` job stops early if PyPI does not serve it.
   Check: `curl -s "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.slicevm"`.

## npm setup

- npm organization `slicevm` owns the `@slicevm` scope.
- Each package has a trusted publisher: GitHub Actions, repository `slicevm/sdk`, workflow
  `release.yml`, environment `npm`, permissions publish and stage publish. No npm token is
  stored. Renaming `release.yml` or the environment breaks publishing until the trust is
  updated (`npx -y npm@11 trust list @slicevm/<pkg>`, `npx -y npm@11 trust github ...`; `npm
  trust` needs npm 11).
- `stage=true` stages instead of publishing; approve each package on npmjs.com under Staged
  Packages (or `npm stage approve <id>`) with 2FA. The MCP Registry is not updated for a staged
  release: after approving, run the `mcp-registry` workflow on `main`.
- A new package needs its first version published once by a maintainer (for example staged
  with a short-lived granular token), then `npx -y npm@11 trust github @slicevm/<pkg> --repo
  slicevm/sdk --file release.yml --env npm --allow-publish`.
- 0.13.5 (2026-11-22) was the first release: staged from CI, approved with 2FA, then trust
  configured for all six packages and the token deleted.
- `@slicevm/cli-darwin-x64` (macOS Intel) was added after 0.15.0: its 0.15.0 was published once
  by hand from the runtime's `slice-macos-x86_64.tar.gz` (SHA-256 checked), packed with the
  binary at mode 0755 (a tarball packed on Windows loses the executable bit), then trusted.
  `@slicevm/cli` lists it from the next release (0.15.1); CI builds it on `macos-15-intel`.
- `@slicevm/cli-linux-arm64-gnu` and `@slicevm/cli-win32-arm64-msvc` were added with runtime
  0.18.2, the first runtime release with arm64 assets. Their 0.18.2 must exist before the release
  can publish them: run the release with `dry_run=true`, download its `npm-dist` artifact (packed
  on Linux, so the binary keeps mode 0755), publish the two tarballs by hand once
  (`npm publish ./slicevm-cli-linux-arm64-gnu-0.18.2.tgz --access public`, same for
  `win32-arm64-msvc`, with 2FA), trust both as above, then run the release normally; it skips
  the two and publishes the rest with provenance.
- `@slicevm/ai-sdk` was added after 0.15.1. It has no binary and depends on `@slicevm/sdk` at the
  same version, so its 0.15.1 can be published by hand once from `main` (`npm run build -w
  packages/ai-sdk`, then `npm publish ./packages/ai-sdk --access public` with 2FA), then trusted
  as above. Releases publish it after `@slicevm/sdk`.
- `@slicevm/langchain` was added after 0.15.1 the same way: publish its 0.15.1 by hand once from
  `main` (`npm run build -w packages/langchain`, then `npm publish ./packages/langchain --access
  public` with 2FA), then trust it. Releases publish it after `@slicevm/sdk`.
- `@slicevm/mastra` was added after 0.15.1 the same way: publish its 0.15.1 by hand once from
  `main` (`npm run build -w packages/mastra`, then `npm publish ./packages/mastra --access public`
  with 2FA), then trust it. Releases publish it after `@slicevm/sdk`.
- The `npm` environment requires a maintainer's approval and only deploys from `main`.

## macOS signing

Unsigned binaries downloaded by npm are not quarantined by Gatekeeper, but signing is still
recommended. The binaries come from the runtime release, so signing (`codesign --sign
"Developer ID Application: ..." --options runtime` and `xcrun notarytool submit`) belongs in the
runtime's release workflow; the packages then carry the signed binaries unchanged.
