// Integration test for local mode against a real `slice` binary.
// Uses SLICE_TEST_BINARY, else the sibling repo build; skipped when absent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { artifactBytes, artifactText, createSlice, saveArtifacts, SliceApiError } from "../dist/index.js";

// The runtime repo is a sibling checkout: <root>/slice next to <root>/<this repo>.
const exe = process.platform === "win32" ? "slice.exe" : "slice";
const DEFAULT_BINARY = fileURLToPath(new URL(`../../../../slice/target/release/${exe}`, import.meta.url));
const binaryPath = process.env.SLICE_TEST_BINARY ?? DEFAULT_BINARY;
const skip = existsSync(binaryPath) ? false : `slice binary not found at ${binaryPath} (set SLICE_TEST_BINARY)`;

// Checks that need a newer runtime are skipped on older binaries (CI tests the released one).
const runtime = skip ? [0, 0, 0] : (execFileSync(binaryPath, ["--version"], { encoding: "utf8" }).match(/(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1).map(Number);
const needs = (version) => {
  const want = version.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((runtime[i] ?? 0) !== want[i]) return (runtime[i] ?? 0) > want[i] ? false : `needs runtime ${version}`;
  return false;
};

test("local mode", { skip }, async (t) => {
  const slice = createSlice({ local: true, binaryPath, timeoutMs: 20_000, localArgs: ["--allow-net=example.com"] });
  t.after(() => slice.close());
  assert.equal(slice.mode, "local");

  await t.test("evaluates TypeScript and maps the result shape", async () => {
    const res = await slice.evalSandbox("const x: number = 21 * 2; console.log('v=' + x); x");
    assert.equal(res.ok, true);
    assert.deepEqual(res.stdout, ["v=42"]);
    assert.equal(res.result, 42);
    assert.equal(res.violation, null);
    assert.equal(res.telemetry.mpkDomain, "none");
    assert.ok(res.telemetry.totalUs > 0);
    assert.ok(res.telemetry.vmExecUs > 0);
    assert.ok(res.telemetry.peakMemoryKb > 0);
    assert.ok(res.telemetry.fuelConsumed > 0);
    assert.match(res.requestId, /^local_\d+$/);
    assert.deepEqual(res.serverTiming, []);
  });

  await t.test("JSON results are parsed, other values stay raw strings", async () => {
    assert.deepEqual((await slice.evalSandbox("JSON.stringify({ a: 1, b: [2] })")).result, { a: 1, b: [2] });
    assert.equal((await slice.evalSandbox("'plain text'")).result, "plain text");
  });

  await t.test("objects and arrays come back as data, not [object Object]", async () => {
    assert.deepEqual((await slice.evalSandbox("({ a: 1, b: [2, 'x'] })")).result, { a: 1, b: [2, "x"] });
    assert.deepEqual((await slice.evalSandbox("const r = { n: 1 }; return r;")).result, { n: 1 });
    assert.deepEqual((await slice.evalSandbox("[1, 2, 3].map((n) => n * 2)")).result, [2, 4, 6]);
    assert.equal((await slice.evalSandbox("undefined")).result, null);
  });

  await t.test("a string containing require( survives a top-level return (runtime 0.14.5)", { skip: needs("0.14.5") }, async () => {
    const res = await slice.evalSandbox('const results = {}; try { require("fs").readFileSync("/etc/hostname", "utf8") } catch (e) { results["require(fs)"] = e.code } return results;');
    assert.deepEqual(res.result, { "require(fs)": "ERR_SLICE_FS_DENIED" });
  });

  await t.test("multiplexes concurrent requests by id", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => slice.evalSandbox(`${i} * 10`)));
    assert.deepEqual(results.map((r) => r.result), [0, 10, 20, 30, 40, 50, 60, 70]);
  });

  await t.test("fuel exhaustion is a violation and the next call still works", async () => {
    const trapped = await slice.evalSandbox("while (true) {}", { fuel: 1000 });
    assert.equal(trapped.ok, false);
    assert.match(trapped.violation, /^CpuFuelExhausted: .*fuel/);
    assert.equal(trapped.result, null, "a trapped run has a null result, as in the hosted API");
    const after = await slice.evalSandbox("1 + 1");
    assert.equal(after.ok, true);
    assert.equal(after.result, 2);
  });

  await t.test("timeoutMs ends a run with WallClockExceeded (runtime 0.14.3)", async () => {
    const res = await slice.evalSandbox("let i = 0; while (true) { i++ }", { fuel: 10_000_000_000, timeoutMs: 200 });
    assert.equal(res.ok, false);
    assert.match(res.violation, /^WallClockExceeded: /);
    assert.equal(res.result, null);
  });

  await t.test("a refused fetch is a catchable error with a stable code (runtime 0.14.3)", async () => {
    const res = await slice.evalSandbox('let c = ""; try { await fetch("https://denied.example.org/") } catch (e) { c = e.code } c');
    assert.equal(res.ok, true);
    assert.equal(res.result, "ERR_SLICE_NET_DENIED");
    assert.ok(Array.isArray(res.deniedCapabilities));
  });

  await t.test("deniedCapabilities lists refused attempts (runtime 0.14.5)", { skip: needs("0.14.5") }, async () => {
    const res = await slice.evalSandbox('try { await fetch("https://denied.example.org/") } catch {} 1');
    assert.deepEqual(res.deniedCapabilities, ["lacks outbound network authority for host 'denied.example.org:443'"]);
  });

  await t.test("each caught refusal reports its own message (runtime 0.14.5)", { skip: needs("0.14.5") }, async () => {
    const res = await slice.evalSandbox(
      'const m = []; for (const p of ["/etc/hostname", "/etc/passwd"]) { try { require("fs").readFileSync(p, "utf8") } catch (e) { m.push(e.message) } } m',
    );
    assert.match(res.result[0], /\/etc\/hostname/);
    assert.match(res.result[1], /\/etc\/passwd/);
    assert.equal(res.deniedCapabilities.length, 2);
  });

  await t.test("refusals share one message format without compartment names (runtime 0.14.7)", { skip: needs("0.14.7") }, async () => {
    const res = await slice.evalSandbox(
      'const m = []; try { await fetch("https://denied.example.org/") } catch (e) { m.push(e.message) } try { require("fs").readFileSync("/etc/hostname") } catch (e) { m.push(e.message) } try { require("child_process").execSync("id") } catch (e) { m.push(e.message) } m',
    );
    assert.equal(res.result.length, 3);
    for (const m of res.result) {
      assert.match(m, /^OCap Violation: lacks /);
      assert.doesNotMatch(m, /Compartment/);
    }
  });

  await t.test("a refused metadata request is catchable and keeps the result (runtime 0.14.7)", { skip: needs("0.14.7") }, async () => {
    const res = await slice.evalSandbox(
      'const r = {}; try { await fetch("http://169.254.169.254/latest/meta-data/") } catch (e) { r.code = e.code } r.after = "kept"; r',
    );
    assert.equal(res.ok, true);
    assert.deepEqual(res.result, { code: "ERR_SLICE_NET_DENIED", after: "kept" });
    assert.match(res.deniedCapabilities[0], /SSRF_METADATA_BLOCKED:169\.254\.169\.254:80/);
    const uncaught = await slice.evalSandbox('await fetch("http://169.254.169.254/"); 1');
    assert.equal(uncaught.ok, false);
    assert.match(uncaught.violation, /^NetAccessDenied: /);
  });

  await t.test("an uncaught refusal is a classified violation with a null result", async () => {
    const res = await slice.evalSandbox('await fetch("https://denied.example.org/")');
    assert.equal(res.ok, false);
    assert.match(res.violation, /^NetAccessDenied: /);
    assert.equal(res.result, null);
  });

  await t.test("uncaught exceptions follow the contract: ok false, violation null, message in result", async () => {
    const res = await slice.evalSandbox('throw new Error("boom")');
    assert.equal(res.ok, false);
    assert.equal(res.violation, null);
    assert.match(String(res.result), /boom/);
    assert.equal(res.exitCode, undefined);
  });

  await t.test("exit codes follow the contract: non-zero is ok false with exitCode, zero stays ok", async () => {
    const failed = await slice.evalSandbox("process.exit(3)");
    assert.equal(failed.ok, false);
    assert.equal(failed.exitCode, 3);
    assert.equal(failed.violation, null);
    const viaProperty = await slice.evalSandbox("process.exitCode = 2; 7");
    assert.equal(viaProperty.ok, false);
    assert.equal(viaProperty.exitCode, 2);
    assert.equal(viaProperty.result, 7);
    const clean = await slice.evalSandbox("process.exit(0)");
    assert.equal(clean.ok, true);
    assert.equal(clean.exitCode, 0);
    assert.equal((await slice.evalSandbox("1")).exitCode, undefined);
  });

  await t.test("per-call allowNet and several audit secrets", async () => {
    const mock = 'Slice.mockFetch("https://example.com/x", {status:200, body:"ok"}); ';
    const allowed = await slice.evalSandbox(mock + 'Slice.fetchSync("https://example.com/x").status', { allowNet: ["example.com"] });
    assert.equal(allowed.result, 200);
    const blocked = await slice.evalSandbox(mock + 'Slice.fetchSync("https://example.com/x?k=pw_two_42").status', {
      allowNet: ["example.com"],
      auditEgress: ["pw_one_41", "pw_two_42"],
    });
    assert.equal(blocked.ok, false);
    assert.match(blocked.violation, /^EgressDlpViolation: /);
  });

  await t.test("deterministicSeed, checkpoints and checkpoint telemetry", async () => {
    const a = await slice.evalSandbox("Math.random()", { deterministicSeed: 7 });
    const b = await slice.evalSandbox("Math.random()", { deterministicSeed: 7 });
    assert.equal(a.result, b.result);
    const off = await slice.evalSandbox("Slice.checkpoint(); 1", { checkpoints: false });
    assert.equal(off.ok, false);
    assert.match(off.violation, /^CheckpointDenied: /);
    const tt = await slice.evalSandbox('Slice.kv.set("a","1"); const id = Slice.checkpoint(); Slice.kv.set("a","2"); Slice.restore(id); Slice.kv.get("a")');
    assert.equal(tt.telemetry.checkpoints, 1);
    assert.equal(tt.telemetry.rollbacks, 1);
  });

  await t.test("budgets above the runtime's default MCP ceiling are honored", async () => {
    const res = await slice.evalSandbox("let i = 0; while (i < 150000000) i++; i", { fuel: 200_000_000 });
    assert.equal(res.ok, true, res.violation ?? "");
  });

  await t.test("artifacts come back in the hosted shape (runtime 0.15.0)", { skip: needs("0.15.0") }, async () => {
    const code = [
      "const fs = require('node:fs');",
      "fs.writeFileSync('/artifacts/chart.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]));",
      "fs.mkdirSync('/artifacts/data', { recursive: true });",
      "fs.writeFileSync('/artifacts/data/rows.csv', 'a,b;1,2;');",
      // Neither an inline image nor short text: slice mcp hands it over as a file.
      "const blob = new Uint8Array(300000); blob[299999] = 7; fs.writeFileSync('/artifacts/blob.bin', blob);",
      "fs.writeFileSync('/artifacts/big.log', 'x'.repeat(300000));",
      "1",
    ].join(" ");
    const res = await slice.evalSandbox(code);
    assert.equal(res.ok, true, res.violation ?? String(res.result));
    assert.deepEqual(res.artifacts.map((a) => [a.name, a.contentType, a.size]), [
      ["big.log", "text/plain", 300000],
      ["blob.bin", "application/octet-stream", 300000],
      ["chart.png", "image/png", 12],
      ["data/rows.csv", "text/csv", 8],
    ]);
    for (const a of res.artifacts) assert.equal(createHash("sha256").update(artifactBytes(a)).digest("hex"), a.sha256, a.name);
    assert.equal(artifactText(res.artifacts[3]), "a,b;1,2;");
    assert.equal(artifactBytes(res.artifacts[1])[299999], 7);
    assert.equal(res.skippedArtifacts, undefined);

    const dir = mkdtempSync(join(tmpdir(), "slice-art-test-"));
    try {
      const written = await saveArtifacts(res, dir);
      assert.equal(written.length, 4);
      assert.equal(readFileSync(join(dir, "data", "rows.csv"), "utf8"), "a,b;1,2;");
      await assert.rejects(saveArtifacts({ artifacts: [{ ...res.artifacts[0], name: "../escape.png" }] }, dir), { code: "bad_request" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // Kept after a violation; secrets dropped and reported; off means refused.
    const stopped = await slice.evalSandbox("require('node:fs').writeFileSync('/artifacts/progress.log', 'step 1'); while (true) {}", { fuel: 200_000 });
    assert.match(stopped.violation, /^CpuFuelExhausted: /);
    assert.deepEqual(stopped.artifacts.map((a) => a.name), ["progress.log"]);
    const leak = await slice.evalSandbox("require('node:fs').writeFileSync('/artifacts/leak.txt', 'tok_local_123456'); 1", { auditEgress: ["tok_local_123456"] });
    assert.equal(leak.artifacts, undefined);
    assert.deepEqual(leak.skippedArtifacts, [{ path: "leak.txt", reason: "auditedSecret" }]);
    assert.ok(leak.deniedCapabilities.includes("artifact:leak.txt"));
    const off = await slice.evalSandbox("try { require('node:fs').writeFileSync('/artifacts/x', 'y'); 'wrote' } catch (e) { e.code }", { artifacts: false });
    assert.equal(off.result, "ERR_SLICE_FS_DENIED");
    assert.equal(off.artifacts, undefined);
    await assert.rejects(slice.evalSandbox("1", { artifacts: "store" }), { code: "unsupported" });
  });

  await t.test("runtime 0.15.4: caps at write time, child fuel, clean globals", { skip: needs("0.15.4") }, async () => {
    const caps = await slice.evalSandbox("const fs = require('node:fs'); let err = null; for (let i = 0; i < 66; i++) { try { fs.writeFileSync('/artifacts/f' + i + '.txt', 'x') } catch (e) { err ??= e.code } } err");
    assert.equal(caps.ok, true);
    assert.equal(caps.result, "ENOSPC");
    assert.equal(caps.artifacts.length, 64);
    assert.equal(caps.skippedArtifacts, undefined);
    assert.ok(caps.deniedCapabilities.some((d) => d.startsWith("artifact:ENOSPC")), caps.deniedCapabilities.join());
    const nested = await slice.evalSandbox("Slice.evalSandbox('let i = 0; while (i < 20000) i++', { fuel: 1000000 }); 1");
    assert.ok(nested.telemetry.childFuelUsed > 0, JSON.stringify(nested.telemetry));
    const plain = await slice.evalSandbox("1");
    assert.equal(plain.telemetry.childFuelUsed, 0);
    await slice.evalSandbox("globalThis.leftover = 1; 1");
    const next = await slice.evalSandbox("'leftover' in globalThis");
    assert.equal(next.result, false);
  });

  await t.test("hostCalls: the code calls named handlers and gets their results (runtime 0.18.2)", { skip: needs("0.18.2") }, async () => {
    const seen = [];
    const res = await slice.evalSandbox(
      `const sum = await Slice.hostCall("add", { a: 2, b: 3 });
       const user = await Slice.hostCall("tools/lookup", { id: 7 });
       const none = await Slice.hostCall("noop");
       return { sum, user, none };`,
      {
        hostCalls: {
          add: (p) => p.a + p.b,
          "tools/lookup": async (p, call) => {
            seen.push([call.name, p]);
            await new Promise((r) => setTimeout(r, 20));
            return { id: p.id, name: "Ada" };
          },
          noop: (p) => {
            seen.push(["noop", p]);
          },
        },
      },
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.result, { sum: 5, user: { id: 7, name: "Ada" }, none: null });
    assert.deepEqual(seen, [["tools/lookup", { id: 7 }], ["noop", null]]);
  });

  await t.test("hostCalls: handler errors and unknown names reach the code as errors (runtime 0.18.2)", { skip: needs("0.18.2") }, async () => {
    const res = await slice.evalSandbox(
      `const out = {};
       try { await Slice.hostCall("fail", 1) } catch (e) { out.fail = e.message }
       try { await Slice.hostCall("toString") } catch (e) { out.unknown = e.code }
       try { await Slice.hostCall("big") } catch (e) { out.big = e.message }
       return out;`,
      {
        hostCalls: {
          fail: () => {
            throw new Error("quota exceeded");
          },
          big: () => 1n,
        },
      },
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.fail, "quota exceeded");
    assert.equal(res.result.unknown, "ERR_SLICE_EXT_DENIED");
    assert.ok(res.deniedCapabilities.some((d) => d.includes("hostCall:toString")), JSON.stringify(res.deniedCapabilities));
    assert.match(res.result.big, /host call result is not JSON/);
    // Without hostCalls the code has no bridge at all.
    const plain = await slice.evalSandbox(`try { await Slice.hostCall("fail") } catch (e) { return e.code }`);
    assert.equal(plain.result, "ERR_SLICE_EXT_DENIED");
  });

  await t.test("hostCalls: concurrent runs each reach their own handlers (runtime 0.18.2)", { skip: needs("0.18.2") }, async () => {
    const runs = Array.from({ length: 6 }, (_, i) =>
      i % 3 === 2
        ? slice.evalSandbox(`${i}`)
        : slice.evalSandbox(`return await Slice.hostCall("who", ${i})`, {
            hostCalls: { who: async (p) => (await new Promise((r) => setTimeout(r, 5 * (6 - i))), `run ${i} got ${p}`) },
          }),
    );
    const results = (await Promise.all(runs)).map((r) => r.result);
    assert.deepEqual(results, ["run 0 got 0", "run 1 got 1", 2, "run 3 got 3", "run 4 got 4", 5]);
  });

  await t.test("hostCalls: options are checked before the run", async () => {
    await assert.rejects(slice.evalSandbox("1", { hostCalls: { a: 1 } }), { code: "bad_request" });
    await assert.rejects(slice.evalSandbox("1", { hostCalls: { "a b": () => 1 } }), { code: "bad_request" });
    await assert.rejects(slice.evalSandbox("1", { hostCalls: [() => 1] }), { code: "bad_request" });
    await assert.rejects(slice.evalSandbox("1", { hostCalls: { a: () => 1 }, deterministicSeed: 7 }), { code: "unsupported" });
  });

  await t.test("remote-only features are rejected with typed errors", async () => {
    await assert.rejects(slice.uploadCas(new Uint8Array([1])), (err) => err instanceof SliceApiError && err.code === "unsupported");
    await assert.rejects(slice.evalSandbox("1", { casDigest: "a".repeat(64) }), { code: "unsupported" });
    await assert.rejects(slice.evalSandbox("1", { secrets: ["OPENAI_API_KEY"] }), { code: "unsupported" });
  });
});

test("a host call handler that never returns is bounded by the client timeoutMs", { skip: skip || needs("0.18.2") }, async () => {
  const slice = createSlice({ local: true, binaryPath, timeoutMs: 1500 });
  try {
    await assert.rejects(
      slice.evalSandbox(`await Slice.hostCall("hang"); 1`, { hostCalls: { hang: () => new Promise(() => {}) } }),
      { code: "timeout" },
    );
    // The stuck process was killed; the next call starts a new one.
    assert.equal((await slice.evalSandbox("2")).result, 2);
  } finally {
    await slice.close();
  }
});

test("a missing binary gives a local_runtime_error", { skip }, async () => {
  const slice = createSlice({ local: true, binaryPath: binaryPath + ".missing" });
  try {
    await assert.rejects(slice.evalSandbox("1"), { code: "local_runtime_error" });
  } finally {
    await slice.close();
  }
});
