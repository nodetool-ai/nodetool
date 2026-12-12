import { gunzipSync } from "node:zlib";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { TRPC_GZIP_THRESHOLD } from "../src/lib/compression.js";
import { compressTrpcPayload } from "../src/lib/trpc-compression.js";

const jsonResponse = (body: string): Response =>
  new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" }
  });

const largeBody = JSON.stringify({
  result: { data: Array.from({ length: 2000 }, (_, i) => ({ id: `m-${i}` })) }
});

describe("compressTrpcPayload", () => {
  it("gzips a large JSON reply for a client that accepts gzip", async () => {
    expect(largeBody.length).toBeGreaterThan(TRPC_GZIP_THRESHOLD);
    const out = await compressTrpcPayload(jsonResponse(largeBody), "gzip, br");
    expect(out).toBeInstanceOf(Response);
    const response = out as Response;
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("vary")).toContain("Accept-Encoding");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.length).toBeLessThan(largeBody.length / 5);
    expect(gunzipSync(bytes).toString()).toBe(largeBody);
  });

  it("leaves a small reply uncompressed", async () => {
    const out = (await compressTrpcPayload(
      jsonResponse('{"result":{"data":1}}'),
      "gzip"
    )) as Response;
    expect(out.headers.get("content-encoding")).toBeNull();
    expect(await out.text()).toBe('{"result":{"data":1}}');
  });

  it.each([undefined, "identity", "br", "gzip;q=0"])(
    "leaves the reply alone for Accept-Encoding %j",
    async (acceptEncoding) => {
      const input = jsonResponse(largeBody);
      expect(await compressTrpcPayload(input, acceptEncoding)).toBe(input);
    }
  );

  it("leaves an event stream alone", async () => {
    const input = new Response("data: 1\n\n", {
      headers: { "content-type": "text/event-stream" }
    });
    expect(await compressTrpcPayload(input, "gzip")).toBe(input);
  });

  // The tRPC Fastify adapter sends a web Response; this is the hook wiring
  // the server uses.
  it("sends a gzipped body through a Fastify onSend hook", async () => {
    const app = Fastify();
    app.addHook("onSend", async (request, _reply, payload) =>
      compressTrpcPayload(payload, request.headers["accept-encoding"])
    );
    app.get("/trpc/models.imageByProvider", async (_request, reply) =>
      reply.send(jsonResponse(largeBody))
    );
    const res = await app.inject({
      method: "GET",
      url: "/trpc/models.imageByProvider",
      headers: { "accept-encoding": "gzip" }
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(res.rawPayload).toString()).toBe(largeBody);
    await app.close();
  });
});
