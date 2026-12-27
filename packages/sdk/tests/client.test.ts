import { afterEach, describe, expect, it } from "vitest";
import { createNodetoolClient } from "../src/client.js";

describe("createNodetoolClient default fetch binding", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("binds global fetch to globalThis so browser-style receiver checks do not throw Illegal invocation", async () => {
    let validReceiverCalls = 0;
    const browserStrictFetch = function (
      this: unknown,
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> {
      void input;
      void init;
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      validReceiverCalls += 1;
      return Promise.resolve(
        new Response(JSON.stringify([{ result: { data: { ok: true } } }]), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      );
    } as typeof fetch;

    globalThis.fetch = browserStrictFetch;

    const client = createNodetoolClient({
      baseUrl: "http://localhost:7777"
    });

    // Calling as a method on `client` passes `this === client` if unbound.
    const res1 = await client.fetch("http://localhost:7777/health");
    expect(res1.ok).toBe(true);
    expect(validReceiverCalls).toBe(1);

    // Calling detached passes `this === undefined` if unbound.
    const detachedFetch = client.fetch;
    const res2 = await detachedFetch("http://localhost:7777/health");
    expect(res2.ok).toBe(true);
    expect(validReceiverCalls).toBe(2);
  });
});
