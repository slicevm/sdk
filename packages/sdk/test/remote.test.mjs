import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { artifactBytes, artifactText, createSlice, SliceApiError } from "../dist/index.js";

const TIMING = 'boot;dur=0.00099;desc="Cold Boot", cas;dur=0.00042;desc="CAS mmap", vm;dur=0.0184;desc="VM Exec", total;dur=0.0312';

const RESULT = {
  ok: true,
  stdout: ["hello"],
  result: { answer: 42 },
  violation: null,
  telemetry: {
    coldBootUs: 0.99,
    casMmapUs: 0,
    vmExecUs: 18.4,
    rollbackUs: 0,
    totalUs: 31.2,
    fuelConsumed: 1234,
    peakMemoryKb: 512,
    mpkDomain: "pkey_02",
    checkpoints: 0,
    rollbacks: 0,
  },
};

let calls;
let responses;
const realFetch = globalThis.fetch;

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

beforeEach(() => {
  calls = [];
  responses = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    return typeof next === "function" ? next() : next;
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("mode selection: apiKey or SLICE_API_KEY means remote, local: true wins", async () => {
  assert.equal(createSlice({ apiKey: "k" }).mode, "remote");
  assert.equal(createSlice({ apiKey: "k", local: true }).mode, "local");
  const prev = process.env.SLICE_API_KEY;
  process.env.SLICE_API_KEY = "env_key";
  try {
    assert.equal(createSlice().mode, "remote");
  } finally {
    if (prev === undefined) delete process.env.SLICE_API_KEY;
    else process.env.SLICE_API_KEY = prev;
  }
  if (!process.env.SLICE_API_KEY) assert.equal(createSlice().mode, "local");
});

test("evalSandbox sends the contract request and returns the result with timing", async () => {
  responses.push(json(200, RESULT, { "x-slice-request-id": "req_01", "server-timing": TIMING }));
  const slice = createSlice({ apiKey: "slice_live_test", baseUrl: "https://api.example.test/" });
  const res = await slice.evalSandbox("1 + 1", { fuel: 1000, memoryKb: 4096, auditEgress: ["sk_1"], casDigest: "a".repeat(64) });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.example.test/v1/sandbox/eval");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.authorization, "Bearer slice_live_test");
  assert.equal(calls[0].init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    code: "1 + 1",
    casDigest: "a".repeat(64),
    options: { fuel: 1000, memoryKb: 4096, auditEgress: ["sk_1"] },
  });

  assert.deepEqual(res.result, { answer: 42 });
  assert.deepEqual(res.telemetry, RESULT.telemetry);
  assert.equal(res.requestId, "req_01");
  assert.equal(res.serverTiming.length, 4);
  assert.deepEqual(res.serverTiming[0], { name: "boot", dur: 0.00099, desc: "Cold Boot" });
});

test("evalSandbox sends secrets by name and surfaces secret_missing", async () => {
  responses.push(json(200, RESULT));
  const slice = createSlice({ apiKey: "k" });
  await slice.evalSandbox("process.env.OPENAI_API_KEY.length", { allowNet: ["api.openai.com"], secrets: ["OPENAI_API_KEY"] });
  assert.deepEqual(JSON.parse(calls[0].init.body), { code: "process.env.OPENAI_API_KEY.length", options: { allowNet: ["api.openai.com"], secrets: ["OPENAI_API_KEY"] } });

  responses.push(json(409, { error: { code: "secret_missing", message: "secret NOT_THERE is not set" } }));
  await assert.rejects(slice.evalSandbox("1", { secrets: ["NOT_THERE"] }), (err) => err instanceof SliceApiError && err.code === "secret_missing" && err.status === 409);
});

test("options are omitted when empty", async () => {
  responses.push(json(200, RESULT));
  await createSlice({ apiKey: "k" }).evalSandbox("x");
  assert.deepEqual(JSON.parse(calls[0].init.body), { code: "x" });
});

test("a sandbox violation is a 200 with ok false, not an error", async () => {
  const violated = { ...RESULT, ok: false, result: null, violation: "EgressDlpViolation: blocked" };
  responses.push(json(200, violated));
  const res = await createSlice({ apiKey: "k" }).evalSandbox("x");
  assert.equal(res.ok, false);
  assert.equal(res.violation, "EgressDlpViolation: blocked");
});

test("503 overloaded is retried with backoff and then succeeds", async () => {
  const overloaded = () => json(503, { error: { code: "overloaded", message: "queue full" } });
  responses.push(overloaded, overloaded, json(200, RESULT));
  const res = await createSlice({ apiKey: "k" }).evalSandbox("x");
  assert.equal(res.ok, true);
  assert.equal(calls.length, 3);
});

test("503 gives up after 3 retries with a typed overloaded error", async () => {
  for (let i = 0; i < 4; i++) responses.push(() => json(503, { error: { code: "overloaded", message: "queue full" } }, { "x-slice-request-id": `req_${i}` }));
  await assert.rejects(createSlice({ apiKey: "k" }).evalSandbox("x"), (err) => {
    assert.ok(err instanceof SliceApiError);
    assert.equal(err.code, "overloaded");
    assert.equal(err.status, 503);
    assert.equal(err.message, "queue full");
    assert.equal(err.requestId, "req_3");
    return true;
  });
  assert.equal(calls.length, 4);
});

test("429 rate_limited (runs in flight) is retried and then succeeds", async () => {
  const busy = () => json(429, { error: { code: "rate_limited", message: "in flight" } }, { "retry-after": "0" });
  responses.push(busy, busy, json(200, RESULT));
  const res = await createSlice({ apiKey: "k" }).evalSandbox("x");
  assert.equal(res.ok, true);
  assert.equal(calls.length, 3);
});

test("429 rate_limited gives up after 8 retries", async () => {
  for (let i = 0; i < 9; i++) responses.push(() => json(429, { error: { code: "rate_limited", message: "in flight" } }, { "retry-after": "0" }));
  await assert.rejects(createSlice({ apiKey: "k" }).evalSandbox("x"), (err) => err instanceof SliceApiError && err.code === "rate_limited");
  assert.equal(calls.length, 9);
});

const ERROR_CASES = [
  [400, "bad_request"],
  [401, "unauthorized"],
  [403, "forbidden"],
  [404, "not_found"],
  [413, "payload_too_large"],
  [429, "quota_exceeded"],
];

for (const [status, code] of ERROR_CASES) {
  test(`HTTP ${status} ${code} maps to SliceApiError without retry`, async () => {
    responses.push(json(status, { error: { code, message: `msg ${code}` } }));
    await assert.rejects(createSlice({ apiKey: "k" }).evalSandbox("x"), (err) => {
      assert.ok(err instanceof SliceApiError);
      assert.equal(err.code, code);
      assert.equal(err.status, status);
      assert.equal(err.message, `msg ${code}`);
      return true;
    });
    assert.equal(calls.length, 1);
  });
}

test("non-JSON error bodies fall back to a status-derived code", async () => {
  responses.push(new Response("<html>bad gateway</html>", { status: 502 }));
  await assert.rejects(createSlice({ apiKey: "k" }).evalSandbox("x"), { name: "SliceApiError", code: "internal", status: 502 });
});

test("network failures become network_error", async () => {
  responses.push(() => {
    throw new TypeError("fetch failed");
  });
  await assert.rejects(createSlice({ apiKey: "k" }).evalSandbox("x"), { code: "network_error", status: 0 });
});

test("timeouts become timeout errors", async () => {
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
    });
  // AbortSignal.timeout uses an unref'd timer; a real fetch holds a socket open, the mock does not.
  const keepAlive = setTimeout(() => {}, 5_000);
  try {
    await assert.rejects(createSlice({ apiKey: "k", timeoutMs: 50 }).evalSandbox("x"), { code: "timeout" });
  } finally {
    clearTimeout(keepAlive);
  }
});

test("uploadCas posts raw bytes and returns the digest", async () => {
  const digest = "f".repeat(64);
  responses.push(json(201, { casDigest: digest, bytes: 3, modules: 1 }));
  const res = await createSlice({ apiKey: "k" }).uploadCas(new Uint8Array([1, 2, 3]));
  assert.equal(calls[0].url, "https://api.slicevm.com/v1/cas/upload");
  assert.equal(calls[0].init.headers["content-type"], "application/octet-stream");
  assert.deepEqual([...calls[0].init.body], [1, 2, 3]);
  assert.deepEqual(res, { casDigest: digest, bytes: 3, modules: 1 });
});

test("empty code is rejected client-side", async () => {
  await assert.rejects(createSlice({ apiKey: "k" }).evalSandbox(""), { code: "bad_request" });
  assert.equal(calls.length, 0);
});

test("hostCalls are local only: Slice Cloud mode throws unsupported without a request", async () => {
  await assert.rejects(createSlice({ apiKey: "k" }).evalSandbox("1", { hostCalls: { a: () => 1 } }), { code: "unsupported" });
  assert.equal(calls.length, 0);
});

test("closed clients reject new calls", async () => {
  const slice = createSlice({ apiKey: "k" });
  await slice.close();
  await assert.rejects(slice.evalSandbox("x"), { code: "unsupported" });
});

test("artifacts: the option is sent and inline files decode", async () => {
  const csv = Buffer.from("a,b;1,2;").toString("base64");
  responses.push(
    json(200, {
      ...RESULT,
      artifacts: [{ name: "data/rows.csv", size: 8, contentType: "text/csv", sha256: "x", data: csv }],
      skippedArtifacts: [{ path: "big.bin", reason: "tooLarge" }],
    }),
  );
  const slice = createSlice({ apiKey: "k", baseUrl: "https://api.test" });
  const res = await slice.evalSandbox("1", { artifacts: "inline" });
  assert.deepEqual(JSON.parse(calls[0].init.body).options, { artifacts: "inline" });
  assert.equal(artifactText(res.artifacts[0]), "a,b;1,2;");
  assert.equal(artifactBytes(res.artifacts[0]).length, 8);
  assert.deepEqual(res.skippedArtifacts, [{ path: "big.bin", reason: "tooLarge" }]);
});

test("functions.invoke posts the input and returns the result with the function", async () => {
  responses.push(json(200, { ...RESULT, function: { name: "hello", version: 3 } }, { "x-slice-request-id": "req_fn" }));
  const slice = createSlice({ apiKey: "k", baseUrl: "https://api.example.test" });
  const res = await slice.functions.invoke("hello", { who: "ada" }, { artifacts: "inline" });
  assert.equal(calls[0].url, "https://api.example.test/v1/functions/hello/invoke");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { input: { who: "ada" }, artifacts: "inline" });
  assert.deepEqual(res.function, { name: "hello", version: 3 });
  assert.equal(res.requestId, "req_fn");
  responses.push(json(200, { ...RESULT, function: { name: "hello", version: 3 } }));
  await slice.functions.invoke("hello");
  assert.deepEqual(JSON.parse(calls[1].init.body), { input: null });
  await assert.rejects(slice.functions.invoke("Bad Name"), (e) => e instanceof SliceApiError && e.code === "bad_request");
  assert.equal(calls.length, 2, "invalid names never reach the API");
});

test("functions.runs reads the run log with filters", async () => {
  const page = { runs: [{ at: "2026-11-28T10:00:00.000Z", runId: "req_1", version: 1, via: "http", key: "ci", ok: true, stopped: false, ms: 3, vmMs: 1, fuel: 10, memKb: 64, error: null, input: null, artifacts: [] }], next: "1.2", retentionDays: 30, logInputs: false };
  responses.push(json(200, page));
  const slice = createSlice({ apiKey: "k", baseUrl: "https://api.example.test" });
  const res = await slice.functions.runs("hello", { status: "failed", limit: 5, before: undefined });
  assert.equal(calls[0].url, "https://api.example.test/v1/functions/hello/runs?status=failed&limit=5");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.body, undefined);
  assert.deepEqual(res, page);
  responses.push(json(403, { error: { code: "forbidden", message: "this key does not have the runs:read scope" } }));
  await assert.rejects(slice.functions.runs("hello"), (e) => e.code === "forbidden" && /runs:read/.test(e.message));
});

test("artifacts: list, listRun, download through the signed link, delete", async () => {
  const kept = { id: "art_" + "a".repeat(32), runId: "req_1", source: "eval", name: "chart.png", size: 4, contentType: "image/png", sha256: "x", createdAt: "t", expiresAt: "t", url: "https://r2.example.test/o", urlExpiresAt: "t" };
  const slice = createSlice({ apiKey: "k", baseUrl: "https://api.example.test" });

  responses.push(json(200, { artifacts: [kept], nextBefore: "2026-11-28T10:00:00Z" }));
  const page = await slice.artifacts.list({ runId: "req_1", limit: 10 });
  assert.equal(calls[0].url, "https://api.example.test/v1/artifacts?runId=req_1&limit=10");
  assert.equal(page.nextBefore, "2026-11-28T10:00:00Z");

  responses.push(json(200, { artifacts: [kept], nextBefore: null }));
  assert.deepEqual(await slice.artifacts.listRun("req_1"), [kept]);
  assert.equal(calls[1].url, "https://api.example.test/v1/runs/req_1/artifacts");

  responses.push(new Response(null, { status: 302, headers: { location: "https://r2.example.test/signed?sig=1" } }));
  responses.push(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
  const bytes = await slice.artifacts.download(kept.id);
  assert.deepEqual([...bytes], [1, 2, 3, 4]);
  assert.equal(calls[2].init.redirect, "manual");
  assert.equal(calls[3].url, "https://r2.example.test/signed?sig=1");
  assert.equal(calls[3].init.headers, undefined, "the API key never goes to the storage host");

  responses.push(json(200, { deleted: 1 }));
  assert.equal(await slice.artifacts.delete(kept.id), true);
  assert.equal(calls[4].init.method, "DELETE");
  responses.push(json(404, { error: { code: "not_found", message: "no such artifact" } }));
  assert.equal(await slice.artifacts.delete(kept.id), false);
  responses.push(json(200, { deleted: 2 }));
  assert.equal(await slice.artifacts.deleteRun("req_1"), 2);
  assert.equal(calls[6].url, "https://api.example.test/v1/runs/req_1/artifacts");

  await assert.rejects(slice.artifacts.listRun("../x"), (e) => e.code === "bad_request");
});

test("functions and artifacts need remote mode", async () => {
  const slice = createSlice({ local: true, binaryPath: "unused" });
  await assert.rejects(slice.functions.runs("hello"), (e) => e.code === "unsupported" && /Slice Cloud/.test(e.message));
  await assert.rejects(slice.artifacts.list(), (e) => e.code === "unsupported");
  await slice.close();
});
