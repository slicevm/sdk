import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from "node:crypto";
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

/** A gateway key pair as the service would hold it. */
function gatewayKey() {
  const pair = generateKeyPairSync("x25519");
  const publicKey = pair.publicKey.export({ format: "jwk" }).x;
  const keyId = createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("hex").slice(0, 16);
  return { pair, publicKey, keyId };
}

/** Opens an envelope the way the gateway does (cloud/gateway/src/secrets.rs). */
function open(gw, envelope, accountId, name) {
  const [v, keyId, eph, nonce, sealed] = envelope.split(".");
  assert.equal(v, "v1");
  assert.equal(keyId, gw.keyId);
  const ephPublic = Buffer.from(eph, "base64url");
  const shared = diffieHellman({ privateKey: gw.pair.privateKey, publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: eph }, format: "jwk" }) });
  const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ephPublic, Buffer.from(gw.publicKey, "base64url")]), Buffer.from("slice-secret-v1"), 32));
  const body = Buffer.from(sealed, "base64url");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"));
  d.setAAD(Buffer.from(`slice-secret-v1|${accountId}|${name}`));
  d.setAuthTag(body.subarray(body.length - 16));
  return Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]).toString("utf8");
}

const SECRET = { name: "OPENAI_API_KEY", hosts: ["api.openai.com"], mode: "egress", createdAt: "t", updatedAt: "t", lastUsedAt: null, usedBy: [] };

test("set seals the value on this machine; only the gateway key opens it, for this account and name", async () => {
  const gw = gatewayKey();
  responses.push(json(200, { keyId: gw.keyId, publicKey: gw.publicKey, accountId: "acc_1", algorithm: "x25519-hkdf-sha256-aes256gcm" }));
  responses.push(json(201, { secret: SECRET, created: true }));
  const slice = createSlice({ apiKey: "k" });
  const value = "sk-test-0123456789 \u00e9";
  const r = await slice.secrets.set("OPENAI_API_KEY", { value, hosts: ["api.openai.com"] });
  assert.deepEqual(r, { secret: SECRET, created: true });

  assert.equal(calls[0].url, "https://api.slicevm.com/v1/manage/secrets/public-key");
  assert.equal(calls[1].url, "https://api.slicevm.com/v1/manage/secrets/OPENAI_API_KEY");
  assert.equal(calls[1].init.method, "POST");
  const body = JSON.parse(calls[1].init.body);
  assert.deepEqual(Object.keys(body).sort(), ["envelope", "hosts"]);
  assert.ok(!calls[1].init.body.includes("sk-test"), "the value is never sent in the clear");
  assert.match(body.envelope, /^v1\.[0-9a-f]{16}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{24,}$/);
  assert.equal(open(gw, body.envelope, "acc_1", "OPENAI_API_KEY"), value);
  assert.throws(() => open(gw, body.envelope, "acc_2", "OPENAI_API_KEY"), "another account does not open it");
  assert.throws(() => open(gw, body.envelope, "acc_1", "OTHER_NAME"), "another name does not open it");
  assert.throws(() => open(gatewayKey(), body.envelope.replace(gw.keyId, "x".repeat(16)), "acc_1", "OPENAI_API_KEY"));

  // The key is cached: a second set does not fetch it again, and a fresh envelope is made.
  responses.push(json(200, { secret: SECRET, created: false }));
  await slice.secrets.set("OPENAI_API_KEY", { value });
  assert.equal(calls.length, 3);
  const again = JSON.parse(calls[2].init.body).envelope;
  assert.notEqual(again, body.envelope);
  assert.equal(open(gw, again, "acc_1", "OPENAI_API_KEY"), value);
});

test("a change without a value sends only what it changes and needs no key", async () => {
  responses.push(json(200, { secret: { ...SECRET, mode: "code" }, created: false }));
  await createSlice({ apiKey: "k" }).secrets.set("OPENAI_API_KEY", { mode: "code" });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), { mode: "code" });
});

test("409 stale_key: fetches the key again and seals once more", async () => {
  const old = gatewayKey();
  const rotated = gatewayKey();
  responses.push(json(200, { keyId: old.keyId, publicKey: old.publicKey, accountId: "acc_1" }));
  responses.push(json(409, { error: { code: "stale_key", message: "sealed to an old key" } }));
  responses.push(json(200, { keyId: rotated.keyId, publicKey: rotated.publicKey, accountId: "acc_1" }));
  responses.push(json(201, { secret: SECRET, created: true }));
  await createSlice({ apiKey: "k" }).secrets.set("OPENAI_API_KEY", { value: "v", hosts: ["api.openai.com"] });
  assert.equal(calls.length, 4);
  assert.equal(open(rotated, JSON.parse(calls[3].init.body).envelope, "acc_1", "OPENAI_API_KEY"), "v");

  // A second stale_key in a row is an error, not a loop.
  const slice = createSlice({ apiKey: "k" });
  responses.push(json(200, { keyId: rotated.keyId, publicKey: rotated.publicKey, accountId: "acc_1" }));
  responses.push(json(409, { error: { code: "stale_key", message: "again" } }));
  responses.push(json(200, { keyId: rotated.keyId, publicKey: rotated.publicKey, accountId: "acc_1" }));
  responses.push(json(409, { error: { code: "stale_key", message: "again" } }));
  await assert.rejects(slice.secrets.set("OPENAI_API_KEY", { value: "v" }), { name: "SliceApiError", code: "stale_key", status: 409 });
});

test("a public key that does not match its key id is refused before anything is sent", async () => {
  const gw = gatewayKey();
  responses.push(json(200, { keyId: "0".repeat(16), publicKey: gw.publicKey, accountId: "acc_1" }));
  await assert.rejects(createSlice({ apiKey: "k" }).secrets.set("OPENAI_API_KEY", { value: "v", hosts: ["h"] }), { code: "internal" });
  assert.equal(calls.length, 1);
});

test("list and delete", async () => {
  const slice = createSlice({ apiKey: "k" });
  responses.push(json(200, { secrets: [SECRET], limit: 25, enabled: true }));
  assert.deepEqual(await slice.secrets.list(), { secrets: [SECRET], limit: 25, enabled: true });
  assert.equal(calls[0].url, "https://api.slicevm.com/v1/manage/secrets");

  responses.push(json(200, { deleted: "OPENAI_API_KEY" }));
  assert.equal(await slice.secrets.delete("OPENAI_API_KEY"), true);
  assert.equal(calls[1].init.method, "DELETE");
  assert.equal(calls[1].url, "https://api.slicevm.com/v1/manage/secrets/OPENAI_API_KEY");

  responses.push(json(200, { deleted: "OPENAI_API_KEY" }));
  await slice.secrets.delete("OPENAI_API_KEY", { force: true });
  assert.equal(calls[2].url, "https://api.slicevm.com/v1/manage/secrets/OPENAI_API_KEY?force=1");

  responses.push(json(404, { error: { code: "not_found", message: "no such secret" } }));
  assert.equal(await slice.secrets.delete("GONE"), false);
});

test("secrets errors keep their codes; an unknown 409 is conflict", async () => {
  const slice = createSlice({ apiKey: "k" });
  for (const [status, code] of [
    [409, "in_use"],
    [409, "limit"],
    [409, "no_plan"],
    [403, "secrets_unavailable"],
    [400, "unknown_secret"],
  ]) {
    responses.push(json(status, { error: { code, message: code } }));
    await assert.rejects(slice.secrets.delete("OPENAI_API_KEY"), (err) => err instanceof SliceApiError && err.code === code && err.status === status);
  }
  responses.push(json(409, { error: { code: "something_new", message: "x" } }));
  await assert.rejects(slice.secrets.list(), { code: "conflict", status: 409 });
});

test("input is checked before any request", async () => {
  const slice = createSlice({ apiKey: "k" });
  await assert.rejects(slice.secrets.set("openai_key", { value: "v", hosts: ["h"] }), { code: "bad_request" });
  await assert.rejects(slice.secrets.set("A".repeat(65), { value: "v", hosts: ["h"] }), { code: "bad_request" });
  await assert.rejects(slice.secrets.set("K", { value: "", hosts: ["h"] }), { code: "bad_request" });
  await assert.rejects(slice.secrets.set("K", { value: "x".repeat(4097), hosts: ["h"] }), { code: "bad_request" });
  await assert.rejects(slice.secrets.set("K", { value: "\u00e9".repeat(2049) }), { code: "bad_request" });
  await assert.rejects(slice.secrets.set("K", { hosts: "h" }), { code: "bad_request" });
  await assert.rejects(slice.secrets.set("K", { mode: "plain" }), { code: "bad_request" });
  await assert.rejects(slice.secrets.set("K", {}), { code: "bad_request" });
  await assert.rejects(slice.secrets.delete("bad name"), { code: "bad_request" });
  assert.equal(calls.length, 0);
});

test("secrets need Slice Cloud", async () => {
  const slice = createSlice({ local: true });
  await assert.rejects(slice.secrets.list(), { code: "unsupported" });
  await slice.close();
});
