import test from "node:test";
import assert from "node:assert/strict";
import { AbortController } from "../env/abort-controller.mjs";
import { Headers, Request, Response, fetch, installFetchGlobals } from "../env/fetch.mjs";
import { ReadableStream } from "../env/streams.mjs";

test("Headers is case-insensitive and supports append, set, get, getSetCookie, iteration", () => {
  const h = new Headers({ "Content-Type": "application/json", "X-Custom": "1" });
  assert.equal(h.get("content-type"), "application/json");
  assert.equal(h.has("X-CUSTOM"), true);
  h.append("x-custom", "2");
  assert.equal(h.get("x-custom"), "1, 2");
  h.append("Set-Cookie", "a=1");
  h.append("set-cookie", "b=2");
  assert.deepEqual(h.getSetCookie(), ["a=1", "b=2"]);
  h.delete("x-custom");
  assert.equal(h.has("x-custom"), false);
  const pairs = [...h.entries()];
  assert.deepEqual(pairs, [
    ["content-type", "application/json"],
    ["set-cookie", "a=1"],
    ["set-cookie", "b=2"]
  ]);
});

test("Response and Request support string, Uint8Array, ReadableStream bodies, json(), and clone()", async () => {
  const r = Response.json({ hello: "world" }, { status: 201 });
  assert.equal(r.status, 201);
  assert.equal(r.ok, true);
  assert.equal(r.headers.get("content-type"), "application/json");

  const r2 = r.clone();
  assert.deepEqual(await r.json(), { hello: "world" });
  assert.equal(r.bodyUsed, true);
  await assert.rejects(() => r.text(), TypeError);
  assert.equal(await r2.text(), '{"hello":"world"}');

  // Stream-backed Response
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("chunk-1-"));
      controller.enqueue(new TextEncoder().encode("chunk-2"));
      controller.close();
    }
  });
  const sr = new Response(stream);
  const srClone = sr.clone();
  assert.equal(await sr.text(), "chunk-1-chunk-2");
  assert.equal(await srClone.text(), "chunk-1-chunk-2");

  // Request with POST body and clone
  const req = new Request("https://example.test/api", {
    method: "post",
    headers: { "X-Test": "yes" },
    body: "payload"
  });
  assert.equal(req.method, "POST");
  assert.equal(req.headers.get("x-test"), "yes");
  const reqClone = req.clone();
  assert.equal(await req.text(), "payload");
  assert.equal(await reqClone.text(), "payload");

  // GET request rejects body
  assert.throws(() => new Request("https://example.test/", { method: "GET", body: "x" }), TypeError);
});

test("fetch refuses cleanly when no HTTP capability is granted", async () => {
  const prevHost = globalThis.__host;
  globalThis.__host = undefined;
  try {
    await assert.rejects(
      () => fetch("https://example.test/data"),
      /http host capability is not granted/i
    );
  } finally {
    globalThis.__host = prevHost;
  }
});

test("fetch uses __host.http capability and honors AbortSignal", async () => {
  const prevHost = globalThis.__host;
  try {
    globalThis.__host = {
      http: {
        bound: () => true,
        getAsync: async (url) => ({
          status: 200,
          url,
          contentType: "application/json",
          body: new TextEncoder().encode(JSON.stringify({ fetched: url }))
        })
      }
    };

    const res = await fetch("https://example.test/item");
    assert.equal(res instanceof Response, true);
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json");
    assert.deepEqual(await res.json(), { fetched: "https://example.test/item" });

    // Pre-aborted signal rejects before calling host
    let called = false;
    globalThis.__host.http.getAsync = async () => {
      called = true;
      return { status: 200, url: "", contentType: "", body: new Uint8Array() };
    };
    const c1 = new AbortController();
    c1.abort("stop-now");
    await assert.rejects(() => fetch("https://example.test/item", { signal: c1.signal }), (e) => e === "stop-now");
    assert.equal(called, false);

    // In-flight abort rejects promptly
    const c2 = new AbortController();
    globalThis.__host.http.getAsync = () => new Promise(() => {});
    const pending = fetch("https://example.test/slow", { signal: c2.signal });
    c2.abort("cancelled-in-flight");
    await assert.rejects(() => pending, (e) => e === "cancelled-in-flight");
  } finally {
    globalThis.__host = prevHost;
  }
});

test("installFetchGlobals attaches Headers, Request, Response, and fetch", () => {
  const target = {};
  installFetchGlobals(target);
  assert.equal(target.Headers, Headers);
  assert.equal(target.Request, Request);
  assert.equal(target.Response, Response);
  assert.equal(target.fetch, fetch);
});
