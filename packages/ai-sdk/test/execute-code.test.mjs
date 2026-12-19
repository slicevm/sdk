import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { generateText, isStepCount } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createSlice } from "@slicevm/sdk";
import { executeCode, modelContent } from "../dist/index.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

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
  const out = await t.execute({ code: "21 * 2" }, { toolCallId: "1", messages: [] });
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
  await t.execute({ code: "1" }, { toolCallId: "1", messages: [] });
  assert.deepEqual(client.calls, [{ code: "1", options: { allowNet: ["api.openai.com"], secrets: ["OPENAI_API_KEY"] } }]);
  assert.match(t.description, /environment holds only process\.env\.OPENAI_API_KEY: /);
  assert.doesNotMatch(executeCode({ client }).description, /environment holds/);
});

test("default description says there is no network", () => {
  assert.match(executeCode({ client: fakeClient({}) }).description, /no network access/);
  assert.equal(executeCode({ client: fakeClient({}), description: "custom" }).description, "custom");
});

test("model output leaves out file bytes and adds images as file parts", () => {
  const out = {
    ok: false,
    result: null,
    stdout: ["x".repeat(30)],
    error: "CpuFuelExhausted: fuel limit reached",
    deniedCapabilities: ["net:evil.example"],
    artifacts: [
      { name: "chart.png", size: 70, contentType: "image/png", sha256: "a", data: PNG },
      { name: "data.csv", size: 4, contentType: "text/csv", sha256: "b", data: "YSxiCg==" },
    ],
  };
  const parts = modelContent(out, true, 10);
  assert.equal(parts.length, 2);
  const summary = JSON.parse(parts[0].text);
  assert.equal(summary.error, "CpuFuelExhausted: fuel limit reached");
  assert.equal(summary.stdout, `${"x".repeat(10)}\n[20 more characters cut]`);
  assert.deepEqual(summary.files.map((f) => f.name), ["chart.png", "data.csv"]);
  assert.ok(!parts[0].text.includes(PNG));
  assert.deepEqual(parts[1], { type: "file", mediaType: "image/png", filename: "chart.png", data: { type: "data", data: PNG } });
  assert.equal(modelContent(out, false).length, 1);
});

test("runs inside generateText: the model calls the tool and gets the result back", async () => {
  const client = fakeClient({ result: 12586269025, stdout: [] });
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
  const { text, steps } = await generateText({
    model,
    tools: { executeCode: executeCode({ client }) },
    stopWhen: isStepCount(3),
    prompt: "What is the 50th Fibonacci number?",
  });
  assert.equal(text, "12586269025");
  assert.equal(steps.length, 2);
  assert.equal(client.calls[0].code, "fib(50)");
  const result = toolMessage.content.find((p) => p.type === "tool-result");
  assert.equal(result.output.type, "content");
  assert.equal(JSON.parse(result.output.value[0].text).result, 12586269025);
});

// Local mode against a real slice binary (CI downloads one; skipped without it).
const binary = process.env.SLICE_TEST_BINARY;
const haveBinary = Boolean(binary && existsSync(binary));

test("local runtime: result, console output and an artifact", { skip: !haveBinary && "no SLICE_TEST_BINARY" }, async () => {
  const client = createSlice({ local: true, binaryPath: binary });
  try {
    const t = executeCode({ client });
    const out = await t.execute(
      {
        code: `
          const fs = require("node:fs");
          const rows: number[] = [1, 2, 3];
          fs.writeFileSync("/artifacts/sum.csv", "sum\\n" + rows.reduce((a, b) => a + b, 0) + "\\n");
          console.log("rows", rows.length);
          rows.reduce((a, b) => a + b, 0);
        `,
      },
      { toolCallId: "1", messages: [] },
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
      { toolCallId: "1", messages: [] },
    );
    assert.equal(out.result, "ERR_SLICE_NET_DENIED");
    assert.deepEqual(out.deniedCapabilities, ["lacks outbound network authority for host 'example.com:443'"]);
  } finally {
    await client.close();
  }
});
