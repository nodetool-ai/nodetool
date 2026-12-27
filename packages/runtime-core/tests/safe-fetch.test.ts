import { describe, expect, it, vi } from "vitest";

import { safeFetch } from "../src/safe-url.js";

function trackedResponse(
  status: number,
  headers?: HeadersInit
): { response: Response; cancelSpy: ReturnType<typeof vi.fn> } {
  const cancelSpy = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("redirect body"));
    },
    cancel: cancelSpy
  });
  return {
    response: new Response(body, { status, headers }),
    cancelSpy
  };
}

describe("safeFetch regression cases", () => {
  it("throws the unsafe URL error instead of raw TypeError for invalid URLs", async () => {
    const transport = vi.fn<typeof fetch>();
    for (const invalid of ["not-a-url", "", "://broken"]) {
      await expect(
        safeFetch(invalid, undefined, 5, transport)
      ).rejects.toThrow("Refusing to fetch unsafe URL");
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([300, 304, 305])(
    "does not follow non-redirect %i status even when Location header is present",
    async (status) => {
      const transport = vi.fn<typeof fetch>(async () =>
        new Response(null, {
          status,
          headers: { location: "https://other.example/moved" }
        })
      );

      const res = await safeFetch("https://example.com/item", undefined, 5, transport);
      expect(res.status).toBe(status);
      expect(transport).toHaveBeenCalledTimes(1);
    }
  );

  it("cancels discarded redirect response bodies before following and on maxRedirects", async () => {
    const hop1 = trackedResponse(302, {
      location: "https://example.com/step2"
    });
    const hop2 = trackedResponse(301, {
      location: "https://example.com/final"
    });
    const finalBody = trackedResponse(200);

    const queue = [hop1.response, hop2.response, finalBody.response];
    const transport: typeof fetch = async () => {
      const next = queue.shift();
      if (!next) throw new Error("unexpected fetch");
      return next;
    };

    const res = await safeFetch("https://example.com/start", undefined, 5, transport);
    expect(res.status).toBe(200);
    expect(hop1.cancelSpy).toHaveBeenCalledTimes(1);
    expect(hop2.cancelSpy).toHaveBeenCalledTimes(1);
    expect(finalBody.cancelSpy).not.toHaveBeenCalled();
    await res.body?.cancel();

    // Exceeding maxRedirects also cancels the final discarded redirect body.
    const loop1 = trackedResponse(302, { location: "https://example.com/a" });
    const loop2 = trackedResponse(302, { location: "https://example.com/b" });
    const loopQueue = [loop1.response, loop2.response];
    await expect(
      safeFetch("https://example.com/a", undefined, 1, async () => {
        const next = loopQueue.shift();
        if (!next) throw new Error("unexpected fetch");
        return next;
      })
    ).rejects.toThrow("Too many redirects");
    expect(loop1.cancelSpy).toHaveBeenCalledTimes(1);
    expect(loop2.cancelSpy).toHaveBeenCalledTimes(1);
  });

  it.each([307, 308])(
    "strips content-* headers alongside body on cross-origin %i redirect",
    async (status) => {
      const seen: RequestInit[] = [];
      const transport: typeof fetch = async (_input, init) => {
        seen.push(init ?? {});
        if (seen.length === 1) {
          return new Response("moved", {
            status,
            headers: { location: "https://other.example/upload" }
          });
        }
        return new Response("ok", { status: 200 });
      };

      const res = await safeFetch(
        "https://api.example.com/upload",
        {
          method: "POST",
          body: '{"secret":true}',
          headers: {
            authorization: "Bearer token",
            "content-type": "application/json",
            "content-length": "15",
            "content-encoding": "gzip",
            "content-language": "en",
            "content-location": "/upload",
            "x-request-id": "req-123"
          }
        },
        5,
        transport
      );

      expect(res.status).toBe(200);
      expect(seen).toHaveLength(2);

      const redirected = seen[1];
      expect(redirected.method).toBe("POST");
      expect(redirected.body).toBeUndefined();
      const headers = new Headers(redirected.headers);
      expect(headers.get("authorization")).toBeNull();
      expect(headers.get("content-type")).toBeNull();
      expect(headers.get("content-length")).toBeNull();
      expect(headers.get("content-encoding")).toBeNull();
      expect(headers.get("content-language")).toBeNull();
      expect(headers.get("content-location")).toBeNull();
      expect(headers.get("x-request-id")).toBe("req-123");
    }
  );
});
