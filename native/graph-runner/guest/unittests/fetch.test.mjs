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

test("ASTRA-F-GUEST-12: Response and Request bodies cannot be consumed more than once", async () => {
  // Consuming byte-backed Response via text() exhausts canonical stream too.
  const r1 = new Response("secret-bytes");
  assert.equal(await r1.text(), "secret-bytes");
  assert.equal(r1.bodyUsed, true);
  await assert.rejects(() => r1.text(), TypeError);
  assert.throws(() => r1.clone(), TypeError);
  const reader1 = r1.body.getReader();
  const next1 = await reader1.read();
  assert.equal(next1.done, true);
  reader1.releaseLock();

  // Reading through a reader and releasing its lock keeps bodyUsed === true.
  const r2 = new Response("once-only");
  const reader2 = r2.body.getReader();
  assert.equal(r2.bodyUsed, false);
  await assert.rejects(() => r2.text(), TypeError);
  assert.throws(() => r2.clone(), TypeError);
  const chunk2 = await reader2.read();
  assert.equal(new TextDecoder().decode(chunk2.value), "once-only");
  reader2.releaseLock();
  assert.equal(r2.bodyUsed, true);
  await assert.rejects(() => r2.text(), TypeError);
  assert.throws(() => r2.clone(), TypeError);

  // Same for Request
  const req = new Request("https://example.test/post", { method: "POST", body: "req-body" });
  const reqReader = req.body.getReader();
  await reqReader.read();
  reqReader.releaseLock();
  assert.equal(req.bodyUsed, true);
  await assert.rejects(() => req.text(), TypeError);
  assert.throws(() => req.clone(), TypeError);
});

test("ASTRA-F-GUEST-13: aborting fetch cancels pending request body streams and invokes native cancel tokens", async () => {
  const prevHost = globalThis.__host;
  try {
    // 1. Pending request body stream cancelled and unlocked on abort
    let cancelReason = null;
    const hangingStream = new ReadableStream({
      pull() {
        return new Promise(() => {});
      },
      cancel(reason) {
        cancelReason = reason;
      }
    });
    globalThis.__host = {
      context: {
        has: (op) => op === "http:request",
        isBinary: () => true,
        callAsync: () => new Promise(() => {})
      }
    };
    const ac1 = new AbortController();
    const p1 = fetch("https://example.test/upload", {
      method: "POST",
      body: hangingStream,
      signal: ac1.signal
    });
    await new Promise((r) => setTimeout(r, 5));
    ac1.abort("abort-body");
    await assert.rejects(() => p1, (e) => e === "abort-body");
    assert.equal(cancelReason, "abort-body");
    assert.equal(hangingStream.locked, false);

    // 2. Native http:request cancelToken is invoked when signal aborts
    const cancelledTokens = [];
    let seenToken = null;
    globalThis.__host = {
      context: {
        has: (op) => op === "http:request",
        isBinary: () => true,
        cancelToken: () => 42,
        cancel: (id) => cancelledTokens.push(id),
        callAsync: (_op, _text, _blobs, token) => {
          seenToken = token;
          return new Promise(() => {});
        }
      }
    };
    const ac2 = new AbortController();
    const p2 = fetch("https://example.test/native", { signal: ac2.signal });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(seenToken, 42);
    ac2.abort("cancel-native");
    await assert.rejects(() => p2, (e) => e === "cancel-native");
    assert.deepEqual(cancelledTokens, [42]);

    // 3. Native __host.http cancelToken is invoked when signal aborts
    const httpCancelled = [];
    let httpSeenToken = null;
    globalThis.__host = {
      http: {
        bound: () => true,
        cancelToken: () => 7,
        cancel: (id) => httpCancelled.push(id),
        getAsync: (_url, opts) => {
          httpSeenToken = opts?.cancelToken;
          return new Promise(() => {});
        }
      }
    };
    const ac3 = new AbortController();
    const p3 = fetch("https://example.test/http-native", { signal: ac3.signal });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(httpSeenToken, 7);
    ac3.abort("cancel-http");
    await assert.rejects(() => p3, (e) => e === "cancel-http");
    assert.deepEqual(httpCancelled, [7]);
  } finally {
    globalThis.__host = prevHost;
  }
});

test("ASTRA-F-GUEST-14: native http:request and __host.http preserve separate Set-Cookie headers via headerEntries", async () => {
  const prevHost = globalThis.__host;
  try {
    globalThis.__host = {
      context: {
        has: (op) => op === "http:request",
        isBinary: () => true,
        callAsync: async () => ({
          text: JSON.stringify({
            status: 200,
            statusText: "OK",
            url: "https://example.test/login",
            headers: { "set-cookie": "a=1, b=2" },
            headerEntries: [
              ["content-type", "text/plain"],
              ["set-cookie", "a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT"],
              ["set-cookie", "b=2; Path=/"]
            ],
            body: { __blob__: 0 }
          }),
          blobs: [new TextEncoder().encode("ok")]
        })
      }
    };
    const res = await fetch("https://example.test/login");
    assert.deepEqual(res.headers.getSetCookie(), [
      "a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT",
      "b=2; Path=/"
    ]);
  } finally {
    globalThis.__host = prevHost;
  }
});

test("ASTRA-F-GUEST-15: fallback __host.http forwards supported options and rejects unsupported ones explicitly", async () => {
  const prevHost = globalThis.__host;
  try {
    // URL-only __host.http must reject custom headers or non-follow redirect instead of silently dropping them.
    globalThis.__host = {
      http: {
        bound: () => true,
        getAsync: async (url) => ({
          status: 200,
          url,
          contentType: "text/plain",
          body: new Uint8Array()
        })
      }
    };
    await assert.rejects(
      () => fetch("https://example.test/range", { headers: { Range: "bytes=0-10" } }),
      /does not support custom headers/i
    );
    await assert.rejects(
      () => fetch("https://example.test/redir", { redirect: "manual" }),
      /does not support redirect "manual"/i
    );

    // Options-capable __host.http receives headers and redirect intact.
    const seen = [];
    globalThis.__host = {
      http: {
        bound: () => true,
        supportsOptions: true,
        getAsync: async (url, opts) => {
          seen.push({ url, opts });
          return {
            status: 206,
            url,
            headerEntries: [
              ["content-type", "application/octet-stream"],
              ["set-cookie", "c1=v1"],
              ["set-cookie", "c2=v2"]
            ],
            body: new Uint8Array([1, 2, 3])
          };
        }
      }
    };
    const res = await fetch("https://example.test/range", {
      headers: { Range: "bytes=0-2", Accept: "application/octet-stream" },
      redirect: "manual"
    });
    assert.equal(res.status, 206);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].opts.redirect, "manual");
    assert.deepEqual(seen[0].opts.headers, [
      ["accept", "application/octet-stream"],
      ["range", "bytes=0-2"]
    ]);
    assert.deepEqual(res.headers.getSetCookie(), ["c1=v1", "c2=v2"]);
  } finally {
    globalThis.__host = prevHost;
  }
});

test("ASTRA-F-GUEST-32: deleting a later header while iterating Headers does not throw", () => {
  const h = new Headers([
    ["a", "1"],
    ["b", "2"],
    ["set-cookie", "s1=1"],
    ["set-cookie", "s2=2"]
  ]);
  const visited = [];
  h.forEach((value, key) => {
    visited.push([key, value]);
    if (key === "a") h.delete("b");
  });
  assert.deepEqual(visited, [
    ["a", "1"],
    ["set-cookie", "s1=1"],
    ["set-cookie", "s2=2"]
  ]);
});

test("fetch preserves string and URLSearchParams request bodies on synchronous http:request while keeping Uint8Array binary", async () => {
  const prevHost = globalThis.__host;
  const seen = [];
  try {
    globalThis.__host = {
      context: {
        has: (op) => op === "http:request",
        call: (_op, payload) => {
          seen.push(JSON.parse(payload));
          return JSON.stringify({
            status: 201,
            headers: { "content-type": "application/json" },
            body: '{"received":42}'
          });
        }
      }
    };

    const r1 = await fetch("https://fixture.invalid/echo", {
      method: "POST",
      body: '{"value":42}',
      headers: { "x-fixture": "yes" }
    });
    assert.equal(r1.status, 201);
    assert.deepEqual(await r1.json(), { received: 42 });
    assert.equal(seen[0].body, '{"value":42}');

    const req = new Request("https://fixture.invalid/echo", {
      method: "POST",
      body: '{"value":42}'
    });
    const reqClone = req.clone();
    await fetch(req);
    assert.equal(req.bodyUsed, true);
    assert.equal(seen[1].body, '{"value":42}');
    await fetch(reqClone);
    assert.equal(seen[2].body, '{"value":42}');

    await fetch("https://fixture.invalid/echo", {
      method: "POST",
      body: new URLSearchParams({ value: "42" })
    });
    assert.equal(seen[3].body, "value=42");

    await fetch("https://fixture.invalid/echo", {
      method: "POST",
      body: new Uint8Array([1, 2, 3])
    });
    assert.deepEqual(seen[4].body, { __bytes__: "AQID" });
  } finally {
    globalThis.__host = prevHost;
  }
});
