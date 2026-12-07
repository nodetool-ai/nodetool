// The fetch of web_fetch in the provider sidecar: the safeFetch rule on each
// hop, a check of every resolved address when the socket connects, and never
// the provider fetch that rewrites vendor origins to their base URLs.
// Run: node --conditions=nodetool-dev --test native/providers/tests/public-fetch.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import * as publicFetch from "../sidecar/public-fetch.mjs";

// A resolver that answers 127.0.0.1 for every name, as a rebinding DNS does.
const toLoopback = (_host, _options, callback) => callback(null, [{ address: "127.0.0.1", family: 4 }]);

test("web_fetch never goes through the provider fetch", async () => {
  const providerFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("the base URL answered");
  };
  try {
    const fetchPublic = publicFetch.createPublicFetch({ resolve: toLoopback });
    await assert.rejects(fetchPublic("https://api.openai.com/page"));
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = providerFetch;
  }
});

test("a name that resolves to a private address is refused when it connects", async () => {
  let asked = 0;
  const fetchPublic = publicFetch.createPublicFetch({
    resolve: (host, options, callback) => {
      asked += 1;
      toLoopback(host, options, callback);
    }
  });
  await assert.rejects(fetchPublic("https://rebind.example/page"), (err) => {
    const text = `${err?.message} ${err?.cause?.message ?? ""}`;
    assert.match(text, /private address/);
    return true;
  });
  assert.ok(asked > 0, "the resolver was not asked");
});

test("the lookup passes public addresses and refuses private ones", async () => {
  assert.equal(typeof publicFetch.publicLookup, "function");
  const answer = (addresses) => (_host, _options, callback) => callback(null, addresses);
  const run = (addresses, options) =>
    new Promise((resolve) => {
      publicFetch.publicLookup(answer(addresses))("example.com", options, (err, address, family) =>
        resolve({ err, address, family }));
    });
  const single = await run([{ address: "93.184.215.14", family: 4 }], { family: 0 });
  assert.equal(single.err, null);
  assert.equal(single.address, "93.184.215.14");
  assert.equal(single.family, 4);
  const all = await run([{ address: "2606:2800:21f:cb07:6820:80da:af6b:8b2c", family: 6 }], { all: true });
  assert.equal(all.err, null);
  assert.deepEqual(all.address, [{ address: "2606:2800:21f:cb07:6820:80da:af6b:8b2c", family: 6 }]);
  for (const blocked of ["10.0.0.1", "169.254.169.254", "::1", "fd00::1"]) {
    const refused = await run([{ address: "93.184.215.14", family: 4 }, { address: blocked, family: 0 }], { all: true });
    assert.match(String(refused.err?.message), /private address/, blocked);
  }
});
