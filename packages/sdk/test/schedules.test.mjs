import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createSlice, SliceApiError } from "../dist/index.js";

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

const ID = "sch_abcdefghijklmnop";
const SCHEDULE = {
  id: ID,
  function: "report",
  cron: "0 9 * * MON-FRI",
  description: "every Monday to Friday at 09:00 UTC",
  input: { team: "sales" },
  enabled: true,
  pausedReason: null,
  pauseAfter: 3,
  failures: 0,
  next: ["2026-12-21T09:00:00.000Z", "2026-12-22T09:00:00.000Z", "2026-12-23T09:00:00.000Z"],
  lastRun: null,
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
};

test("list: the account's schedules, or one function's with the plan's limits", async () => {
  const slice = createSlice({ apiKey: "k" });
  responses.push(json(200, { schedules: [SCHEDULE] }));
  assert.deepEqual(await slice.schedules.list(), { schedules: [SCHEDULE] });
  assert.equal(calls[0].url, "https://api.slicevm.com/v1/manage/schedules");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers.authorization, "Bearer k");

  const limits = { schedules: 5, minIntervalMinutes: 5, used: 1 };
  responses.push(json(200, { schedules: [SCHEDULE], limits }));
  assert.deepEqual((await slice.schedules.list("report")).limits, limits);
  assert.equal(calls[1].url, "https://api.slicevm.com/v1/manage/functions/report/schedules");
});

test("create sends the fields given, with an idempotency key per call, and returns the schedule", async () => {
  const slice = createSlice({ apiKey: "k" });
  responses.push(json(201, { schedule: SCHEDULE }));
  const s = await slice.schedules.create("report", { cron: "0 9 * * MON-FRI", input: { team: "sales" } });
  assert.deepEqual(s, SCHEDULE);
  assert.equal(calls[0].url, "https://api.slicevm.com/v1/manage/functions/report/schedules");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { cron: "0 9 * * MON-FRI", input: { team: "sales" } });
  const key = calls[0].init.headers["idempotency-key"];
  assert.match(key, /^[0-9a-f-]{36}$/);

  // A 503 is retried with the same key, so the service adds the schedule once.
  responses.push(json(503, { error: { code: "overloaded", message: "busy" } }, { "retry-after": "0" }));
  responses.push(json(201, { schedule: SCHEDULE }));
  await slice.schedules.create("report", { cron: "@hourly", pauseAfter: 0, enabled: false });
  assert.deepEqual(JSON.parse(calls[1].init.body), { cron: "@hourly", enabled: false, pauseAfter: 0 });
  assert.equal(calls[1].init.headers["idempotency-key"], calls[2].init.headers["idempotency-key"]);
  assert.notEqual(calls[1].init.headers["idempotency-key"], key);
});

test("update sends only the changed fields; delete is false when the schedule is gone", async () => {
  const slice = createSlice({ apiKey: "k" });
  responses.push(json(200, { schedule: { ...SCHEDULE, enabled: true, failures: 0 } }));
  await slice.schedules.update(ID, { enabled: true });
  assert.equal(calls[0].url, `https://api.slicevm.com/v1/manage/schedules/${ID}`);
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { enabled: true });

  responses.push(json(200, { deleted: ID }));
  assert.equal(await slice.schedules.delete(ID), true);
  assert.equal(calls[1].init.method, "DELETE");
  assert.equal(calls[1].url, `https://api.slicevm.com/v1/manage/schedules/${ID}`);
  responses.push(json(404, { error: { code: "not_found", message: "no such schedule" } }));
  assert.equal(await slice.schedules.delete(ID), false);
});

test("preview encodes the cron and returns the answer as is", async () => {
  const slice = createSlice({ apiKey: "k" });
  const answer = { valid: true, cron: "*/5 * * * *", description: "every 5 minutes", next: [], shortestIntervalMinutes: 5, allowed: true, minIntervalMinutes: 5 };
  responses.push(json(200, answer));
  assert.deepEqual(await slice.schedules.preview("*/5 * * * *"), answer);
  assert.equal(calls[0].url, "https://api.slicevm.com/v1/manage/schedules/preview?cron=*%2F5+*+*+*+*");
  responses.push(json(200, { valid: false, error: "minute: 61 is out of range" }));
  assert.equal((await slice.schedules.preview("61 * * * *")).valid, false);
});

test("a plan limit comes back as SliceApiError limit with the service's message", async () => {
  const slice = createSlice({ apiKey: "k" });
  const message = 'cron: "* * * * *" runs more often than your Pro plan allows (at most every 5 minutes)';
  responses.push(json(409, { error: { code: "limit", message } }));
  await assert.rejects(slice.schedules.create("report", { cron: "* * * * *" }), (err) => {
    assert.ok(err instanceof SliceApiError);
    assert.equal(err.code, "limit");
    assert.equal(err.status, 409);
    assert.equal(err.message, message);
    return true;
  });
});

test("bad arguments are refused before any request", async () => {
  const slice = createSlice({ apiKey: "k" });
  const bad = [
    () => slice.schedules.list("Bad Name"),
    () => slice.schedules.create("report", {}),
    () => slice.schedules.create("report", { cron: "" }),
    () => slice.schedules.create("report", { cron: "x".repeat(101) }),
    () => slice.schedules.create("report", { cron: "@daily", pauseAfter: 101 }),
    () => slice.schedules.create("report", { cron: "@daily", pauseAfter: 1.5 }),
    () => slice.schedules.create("report", { cron: "@daily", enabled: "yes" }),
    () => slice.schedules.create("report", { cron: "@daily", input: "x".repeat(16 * 1024) }),
    () => slice.schedules.create("report", { cron: "@daily", input: () => 1 }),
    () => slice.schedules.update(ID, {}),
    () => slice.schedules.update("sch_BAD", { enabled: true }),
    () => slice.schedules.delete("../secrets"),
    () => slice.schedules.preview(""),
  ];
  for (const call of bad) {
    await assert.rejects(call(), (err) => err instanceof SliceApiError && err.code === "bad_request");
  }
  assert.equal(calls.length, 0);
});

test("run log filter takes via schedule", async () => {
  const slice = createSlice({ apiKey: "k" });
  responses.push(json(200, { runs: [], next: null }));
  await slice.functions.runs("report", { via: "schedule" });
  assert.equal(calls[0].url, "https://api.slicevm.com/v1/functions/report/runs?via=schedule");
});

test("local mode has no schedules", async () => {
  const slice = createSlice({ local: true, binaryPath: "/nonexistent/slice" });
  await assert.rejects(slice.schedules.list(), (err) => err instanceof SliceApiError && err.code === "unsupported");
  await slice.close();
});
