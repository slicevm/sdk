import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { ToolMessage } from "@langchain/core/messages";
import { createAgent, FakeToolCallingModel } from "langchain";
import { createSlice } from "@slicevm/sdk";
import { SliceSandbox, modelContent } from "../dist/index.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function fakeClient(result) {
  const calls = [];
  let closed = 0;
  return {
    calls,
    get closed() {
      return closed;
    },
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
    async close() {
      closed++;
    },
  };
}

const call = (code, id = "c1") => ({ type: "tool_call", id, name: "execute_code", args: { code } });

test("passes the code and the configured limits, never model-chosen ones", async () => {
  const client = fakeClient({ result: 42, stdout: ["hi"] });
  const sandbox = new SliceSandbox({ client, fuel: 1000, memoryKb: 2048, allowNet: ["api.github.com"] });
  const msg = await sandbox.invoke(call("21 * 2"));
  assert.deepEqual(client.calls, [{ code: "21 * 2", options: { fuel: 1000, memoryKb: 2048, allowNet: ["api.github.com"] } }]);
  assert.ok(ToolMessage.isInstance(msg));
  assert.equal(msg.tool_call_id, "c1");
  assert.deepEqual(JSON.parse(msg.content), { ok: true, result: 42, stdout: "hi" });
  assert.equal(msg.artifact.ok, true);
  assert.equal(msg.artifact.runId, "req_1");
  assert.match(sandbox.description, /limited to api\.github\.com/);
});

test("secrets are passed by name and the description names them", async () => {
  const client = fakeClient({ result: 200 });
  const sandbox = new SliceSandbox({ client, allowNet: ["api.openai.com"], secrets: ["OPENAI_API_KEY"] });
  await sandbox.invoke(call("1"));
  assert.deepEqual(client.calls, [{ code: "1", options: { allowNet: ["api.openai.com"], secrets: ["OPENAI_API_KEY"] } }]);
  assert.match(sandbox.description, /environment holds only process\.env\.OPENAI_API_KEY: /);
  assert.doesNotMatch(new SliceSandbox({ client }).description, /environment holds/);
});

test("name and description defaults, and overrides", () => {
  const sandbox = new SliceSandbox({ client: fakeClient({}) });
  assert.equal(sandbox.name, "execute_code");
  assert.match(sandbox.description, /no network access/);
  const custom = new SliceSandbox({ client: fakeClient({}), name: "run_js", description: "custom" });
  assert.equal(custom.name, "run_js");
  assert.equal(custom.description, "custom");
});

test("close() closes only a client the tool created", async () => {
  const given = fakeClient({});
  const sandbox = new SliceSandbox({ client: given });
  await sandbox.invoke(call("1"));
  await sandbox.close();
  assert.equal(given.closed, 0);
});

test("model content leaves out file bytes and adds images as image blocks", () => {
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
  assert.deepEqual(parts[1], { type: "image", mimeType: "image/png", data: PNG });
  assert.equal(typeof modelContent(out), "string", "images are off by default");
});

test("runs inside createAgent: the model calls the tool and gets the result back", async () => {
  const client = fakeClient({ result: 12586269025 });
  const model = new FakeToolCallingModel({ toolCalls: [[{ id: "c1", name: "execute_code", args: { code: "fib(50)" } }], []] });
  const agent = createAgent({ model, tools: [new SliceSandbox({ client })] });
  const { messages } = await agent.invoke({ messages: [{ role: "user", content: "What is the 50th Fibonacci number?" }] });
  assert.equal(client.calls[0].code, "fib(50)");
  const toolMsg = messages.find((m) => ToolMessage.isInstance(m));
  assert.equal(JSON.parse(toolMsg.content).result, 12586269025);
  assert.equal(toolMsg.artifact.result, 12586269025);
});

// Local mode against a real slice binary (CI downloads one; skipped without it).
const binary = process.env.SLICE_TEST_BINARY;
const haveBinary = Boolean(binary && existsSync(binary));

test("local runtime: result, console output and an artifact", { skip: !haveBinary && "no SLICE_TEST_BINARY" }, async () => {
  const client = createSlice({ local: true, binaryPath: binary });
  try {
    const msg = await new SliceSandbox({ client }).invoke(
      call(`
        const fs = require("node:fs");
        const rows: number[] = [1, 2, 3];
        fs.writeFileSync("/artifacts/sum.csv", "sum\\n" + rows.reduce((a, b) => a + b, 0) + "\\n");
        console.log("rows", rows.length);
        rows.reduce((a, b) => a + b, 0);
      `),
    );
    const out = msg.artifact;
    assert.equal(out.ok, true, out.error ?? "");
    assert.equal(out.result, 6);
    assert.deepEqual(out.stdout, ["rows 3"]);
    assert.equal(out.artifacts[0].name, "sum.csv");
    assert.equal(Buffer.from(out.artifacts[0].data, "base64").toString(), "sum\n6\n");
    assert.ok(!msg.content.includes(out.artifacts[0].data));
  } finally {
    await client.close();
  }
});

test("local runtime: network is refused and reported", { skip: !haveBinary && "no SLICE_TEST_BINARY" }, async () => {
  const client = createSlice({ local: true, binaryPath: binary });
  try {
    const msg = await new SliceSandbox({ client }).invoke(
      call(`let r = "reached"; try { await fetch("https://example.com") } catch (e) { r = e.code } r`),
    );
    assert.equal(msg.artifact.result, "ERR_SLICE_NET_DENIED");
    assert.deepEqual(msg.artifact.deniedCapabilities, ["lacks outbound network authority for host 'example.com:443'"]);
  } finally {
    await client.close();
  }
});
