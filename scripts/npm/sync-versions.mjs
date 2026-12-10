#!/usr/bin/env node
// Sets and checks the versions of the two package groups.
//
// Usage:
//   node scripts/npm/sync-versions.mjs runtime 0.15.4   binary group: @slicevm/cli and the platform packages
//   node scripts/npm/sync-versions.mjs libs 0.15.6      library group: sdk, mcp, ai-sdk, langchain, mastra, server.json
//   node scripts/npm/sync-versions.mjs --check          exit 1 if the groups or their ranges disagree
//
// Groups:
//   runtime  @slicevm/cli and every @slicevm/cli-<target>. Always the runtime version printed by
//            `slice --version`; a release of a new version builds the runtime tag v<version>.
//   libs     @slicevm/sdk, @slicevm/mcp, @slicevm/ai-sdk, @slicevm/langchain, @slicevm/mastra and
//            packages/mcp/server.json. One version of their own, released without a runtime build.
// Both groups share the release line (major.minor, for example 0.15): a new runtime line needs a
// libs release on that line too.
//
// Pinning rules:
//   @slicevm/cli optionalDependencies -> exact runtime version (binaries must match the wrapper)
//   @slicevm/mcp dependency on @slicevm/cli -> ^<runtime version when libs were set>
//   @slicevm/sdk optional peer on @slicevm/cli -> the same range
//   @slicevm/ai-sdk, @slicevm/langchain and @slicevm/mastra dependency on @slicevm/sdk -> ^<libs version>
//   packages/mcp/server.json (MCP Registry entry) -> libs version and its npm package version;
//   its name must equal @slicevm/mcp's mcpName (the registry checks the published package).
//   Its PyPI package (slicevm-mcp, released from slicevm/sdk-python) keeps its own version, set
//   by hand; --check only requires a valid version (an older line is fine: npm ships a new line
//   before PyPI does).
//
// The lower bound of the @slicevm/cli range is the oldest runtime the libraries were tested with.
// Raise it (run `libs` again after a `runtime` bump) when a library needs a newer runtime.
import { join } from "node:path";
import { loadManifest, packagesDir, parseArgs, readJson, writeJson } from "./lib.mjs";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;

const args = parseArgs(process.argv.slice(2));
const manifest = await loadManifest();

const serverJson = join(packagesDir, "mcp", "server.json");
const runtimePaths = [join(packagesDir, "cli", "package.json"), ...manifest.targets.map((t) => join(t.dir, "package.json"))];
const libPaths = ["mcp", "sdk", "ai-sdk", "langchain", "mastra"].map((p) => join(packagesDir, p, "package.json"));

const line = (v) => {
  const m = SEMVER.exec(v);
  return m ? `${m[1]}.${m[2]}` : null;
};
const cmp = (a, b) => {
  const x = SEMVER.exec(a).slice(1, 4).map(Number);
  const y = SEMVER.exec(b).slice(1, 4).map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};
/** True when `version` satisfies a caret range `^x.y.z` (0.x semantics: same major.minor, at least x.y.z). */
const caretCovers = (range, version) => {
  const floor = /^\^(.+)$/.exec(range)?.[1];
  if (!floor || !SEMVER.test(floor)) return false;
  return line(floor) === line(version) && cmp(version, floor) >= 0;
};

if (args.check) {
  const errors = [];
  const runtimeVersions = new Map();
  for (const p of runtimePaths) {
    const pkg = await readJson(p);
    runtimeVersions.set(pkg.name, pkg.version);
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) runtimeVersions.set(`${pkg.name} -> ${name}`, range);
  }
  const libVersions = new Map();
  const libPkgs = [];
  for (const p of libPaths) {
    const pkg = await readJson(p);
    libPkgs.push(pkg);
    libVersions.set(pkg.name, pkg.version);
  }
  const server = await readJson(serverJson);
  libVersions.set(`server.json ${server.name}`, server.version);
  const npmEntries = (server.packages ?? []).filter((p) => p.registryType === "npm");
  const otherEntries = (server.packages ?? []).filter((p) => p.registryType !== "npm");
  for (const p of npmEntries) libVersions.set(`server.json -> ${p.identifier}`, p.version);

  console.log("runtime group:");
  for (const [k, v] of runtimeVersions) console.log(`  ${k}: ${v}`);
  console.log("libs group:");
  for (const [k, v] of libVersions) console.log(`  ${k}: ${v}`);

  const runtimeSet = new Set(runtimeVersions.values());
  const libSet = new Set(libVersions.values());
  if (runtimeSet.size !== 1) errors.push(`runtime group disagrees: ${[...runtimeSet].join(", ")}`);
  if (libSet.size !== 1) errors.push(`libs group disagrees: ${[...libSet].join(", ")}`);
  const runtime = [...runtimeSet][0];
  const libs = [...libSet][0];

  if (runtimeSet.size === 1 && libSet.size === 1) {
    if (line(runtime) !== line(libs)) {
      errors.push(`release lines differ: runtime ${runtime} is on ${line(runtime)}, libs ${libs} on ${line(libs)}; run \`npm run npm:version -- libs ${line(runtime)}.0\``);
    }
    console.log("ranges:");
    for (const pkg of libPkgs) {
      const ranges = [
        ["dependencies", "@slicevm/cli", runtime],
        ["peerDependencies", "@slicevm/cli", runtime],
        ["dependencies", "@slicevm/sdk", libs],
      ];
      for (const [field, dep, target] of ranges) {
        const range = pkg[field]?.[dep];
        if (!range) continue;
        const ok = caretCovers(range, target);
        console.log(`  ${pkg.name} ${field} ${dep} ${range} covers ${target}: ${ok ? "yes" : "NO"}`);
        if (!ok) errors.push(`${pkg.name} ${field} ${dep} ${range} does not cover ${target}; run \`npm run npm:version -- libs <version>\``);
      }
    }
  }

  for (const p of otherEntries) {
    console.log(`server.json -> ${p.registryType} ${p.identifier}: ${p.version} (own version)`);
    if (!SEMVER.test(p.version ?? "")) errors.push(`server.json ${p.registryType} ${p.identifier} has no valid version`);
  }

  const mcp = libPkgs.find((p) => p.name === "@slicevm/mcp");
  if (mcp.mcpName !== server.name) errors.push(`@slicevm/mcp mcpName (${mcp.mcpName}) must equal server.json name (${server.name})`);

  if (errors.length) {
    console.error(`\n${errors.join("\n")}`);
    process.exit(1);
  }
  console.log(`\nruntime group at ${runtime}, libs group at ${libs}`);
  process.exit(0);
}

const [group, version] = args._;
if (!["runtime", "libs"].includes(group) || !version || !SEMVER.test(version)) {
  console.error("usage: node scripts/npm/sync-versions.mjs runtime <semver> | libs <semver> | --check");
  process.exit(2);
}

if (group === "runtime") {
  for (const p of runtimePaths) {
    const pkg = await readJson(p);
    pkg.version = version;
    if (pkg.name === "@slicevm/cli") {
      pkg.optionalDependencies = Object.fromEntries(manifest.targets.map((t) => [t.packageName, version]));
    }
    await writeJson(p, pkg);
    console.log(`${pkg.name} -> ${version}`);
  }
  const sdk = await readJson(join(packagesDir, "sdk", "package.json"));
  if (line(sdk.version) !== line(version)) {
    console.log(`\nnew release line ${line(version)}: also run \`npm run npm:version -- libs ${line(version)}.0\``);
  }
} else {
  const cli = await readJson(join(packagesDir, "cli", "package.json"));
  if (line(cli.version) !== line(version)) {
    console.error(`libs ${version} must be on the runtime's release line ${line(cli.version)} (runtime ${cli.version})`);
    process.exit(1);
  }
  const cliRange = `^${cli.version}`;
  for (const p of libPaths) {
    const pkg = await readJson(p);
    pkg.version = version;
    if (pkg.dependencies?.["@slicevm/cli"]) pkg.dependencies["@slicevm/cli"] = cliRange;
    if (pkg.peerDependencies?.["@slicevm/cli"]) pkg.peerDependencies["@slicevm/cli"] = cliRange;
    if (pkg.dependencies?.["@slicevm/sdk"]) pkg.dependencies["@slicevm/sdk"] = `^${version}`;
    await writeJson(p, pkg);
    console.log(`${pkg.name} -> ${version}`);
  }
  const server = await readJson(serverJson);
  server.version = version;
  for (const p of server.packages ?? []) if (p.registryType === "npm") p.version = version;
  await writeJson(serverJson, server);
  console.log(`server.json ${server.name} -> ${version}`);
  for (const p of server.packages ?? []) {
    if (p.registryType !== "npm") console.log(`server.json ${p.registryType} ${p.identifier} stays at ${p.version} (set by hand)`);
  }
  console.log(`@slicevm/cli range in the libraries: ${cliRange}`);
}
