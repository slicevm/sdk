import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { Agent } from "@mastra/core/agent";
import { MockLanguageModelV4 } from "ai/test";
import { createSlice } from "@slicevm/sdk";
import { executeCode, modelText } from "../dist/index.js";

function fakeClient(result) {
  const calls = [];
  return {
    calls,
    mode: "remote",
    async evalSandbox(code, options) {
      calls.push({ code, options });
      return {
        ok: true,
        stdout: [],
        result: null,
        violation: null,
        telemetry: {},
        serverTiming: [],
        requestId: "req_1",
        ...result,
      };
    },
    async uploadCas() {
      throw new Error("unused");
    },
    async close() {},
  };
}

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

test("passes the code and the configured limits, never model-chosen ones", async () => {
  const client = fakeClient({ result: 42, stdout: ["hi"] });
  const t = executeCode({ client, fuel: 1000, memoryKb: 2048, allowNet: ["api.github.com"] });
  const out = await t.execute({ code: "21 * 2" }, {});
  assert.deepEqual(client.calls, [{ code: "21 * 2", options: { fuel: 1000, memoryKb: 2048, allowNet: ["api.github.com"] } }]);
  assert.equal(out.ok, true);
  assert.equal(out.result, 42);
  assert.deepEqual(out.stdout, ["hi"]);
  assert.equal(out.runId, "req_1");
  assert.match(t.description, /limited to api\.github\.com/);
});

test("secrets are passed by name and the description names them", async () => {
  const client = fakeClient({ result: 200 });
  const t = executeCode({ client, allowNet: ["api.openai.com"], secrets: ["OPENAI_API_KEY"] });
  await t.execute({ code: "1" }, {});
  assert.deepEqual(client.calls, [{ code: "1", options: { allowNet: ["api.openai.com"], secrets: ["OPENAI_API_KEY"] } }]);
  assert.match(t.description, /environment holds only process\.env\.OPENAI_API_KEY: /);
  assert.doesNotMatch(executeCode({ client }).description, /environment holds/);
});

test("id and description defaults, and overrides", () => {
  const t = executeCode({ client: fakeClient({}) });
  assert.equal(t.id, "execute_code");
  assert.match(t.description, /no network access/);
  const custom = executeCode({ client: fakeClient({}), id: "run_js", description: "custom" });
  assert.equal(custom.id, "run_js");
  assert.equal(custom.description, "custom");
});

test("model text leaves out file bytes and cuts long output", () => {
  const out = {
    ok: false,
    result: null,
    stdout: ["x".repeat(30)],
    error: "CpuFuelExhausted: fuel limit reached",
    deniedCapabilities: ["net:evil.example"],
    artifacts: [{ name: "data.csv", size: 4, contentType: "text/csv", sha256: "b", data: "YSxiCg==" }],
  };
  const text = modelText(out, 10);
  const summary = JSON.parse(text);
  assert.equal(summary.error, "CpuFuelExhausted: fuel limit reached");
  assert.equal(summary.stdout, `${"x".repeat(10)}\n[20 more characters cut]`);
  assert.deepEqual(summary.files, [{ name: "data.csv", size: 4, contentType: "text/csv" }]);
  assert.ok(!text.includes("YSxiCg=="));
});

test("toModelOutput accepts both call shapes Mastra uses", () => {
  const out = { ok: true, result: 1, stdout: [], error: null, artifacts: [] };
  const t = executeCode({ client: fakeClient({}) });
  const direct = t.toModelOutput(out);
  const wrapped = t.toModelOutput({ toolCallId: "c1", input: { code: "1" }, output: out });
  assert.deepEqual(direct, { type: "text", value: modelText(out) });
  assert.deepEqual(wrapped, direct);
});

test("runs inside a Mastra agent: the model gets the summary, the app keeps the files", async () => {
  const client = fakeClient({
    result: 12586269025,
    artifacts: [{ name: "fib.csv", size: 12, contentType: "text/csv", sha256: "s", data: "MTI1ODYyNjkwMjU=" }],
  });
  let step = 0;
  let toolMessage;
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      step++;
      if (step === 1) {
        return {
          content: [{ type: "tool-call", toolCallId: "c1", toolName: "executeCode", input: JSON.stringify({ code: "fib(50)" }) }],
          finishReason: { unified: "tool-calls", raw: "tool_use" },
          usage,
          warnings: [],
        };
      }
      toolMessage = options.prompt.find((m) => m.role === "tool");
      return { content: [{ type: "text", text: "12586269025" }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] };
    },
  });
  const agent = new Agent({ id: "t", name: "t", instructions: "Compute.", model, tools: { executeCode: executeCode({ client }) } });
  const r = await agent.generate("What is the 50th Fibonacci number?", { maxSteps: 3 });
  assert.equal(r.text, "12586269025");
  assert.equal(client.calls[0].code, "fib(50)");

  const sent = JSON.stringify(toolMessage.content);
  assert.ok(sent.includes("12586269025"));
  assert.ok(sent.includes("fib.csv"));
  assert.ok(!sent.includes("MTI1ODYyNjkwMjU="), "file bytes must not reach the model");

  const results = r.steps.flatMap((s) => s.toolResults).map((t) => t.payload?.result ?? t.result);
  assert.equal(results[0].artifacts[0].data, "MTI1ODYyNjkwMjU=");
});

// Local mode against a real slice binary (CI downloads one; skipped without it).
const binary = process.env.SLICE_TEST_BINARY;
const haveBinary = Boolean(binary && existsSync(binary));

test("local runtime: result, console output and an artifact", { skip: !haveBinary && "no SLICE_TEST_BINARY" }, async () => {
  const client = createSlice({ local: true, binaryPath: binary });
  try {
    const out = await executeCode({ client }).execute(
      {
        code: `
          const fs = require("node:fs");
          const rows: number[] = [1, 2, 3];
          fs.writeFileSync("/artifacts/sum.csv", "sum\\n" + rows.reduce((a, b) => a + b, 0) + "\\n");
          console.log("rows", rows.length);
          rows.reduce((a, b) => a + b, 0);
        `,
      },
      {},
    );
    assert.equal(out.ok, true, out.error ?? "");
    assert.equal(out.result, 6);
    assert.deepEqual(out.stdout, ["rows 3"]);
    assert.equal(out.artifacts[0].name, "sum.csv");
    assert.equal(Buffer.from(out.artifacts[0].data, "base64").toString(), "sum\n6\n");
  } finally {
    await client.close();
  }
});

test("local runtime: network is refused and reported", { skip: !haveBinary && "no SLICE_TEST_BINARY" }, async () => {
  const client = createSlice({ local: true, binaryPath: binary });
  try {
    const out = await executeCode({ client }).execute(
      { code: `let r = "reached"; try { await fetch("https://example.com") } catch (e) { r = e.code } r` },
      {},
    );
    assert.equal(out.result, "ERR_SLICE_NET_DENIED");
    assert.deepEqual(out.deniedCapabilities, ["lacks outbound network authority for host 'example.com:443'"]);
  } finally {
    await client.close();
  }
});
