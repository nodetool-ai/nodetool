import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import sdkV1Routes, { type SdkV1RouteApiOptions } from "../src/routes/sdk-v1.js";
import type { SdkV1ImplementationBoundary } from "../src/sdk/sdk-v1-handler-map.js";

function createTestBoundary(
  overrides: Partial<SdkV1ImplementationBoundary["handlers"]> = {}
): SdkV1ImplementationBoundary {
  const unimplemented = vi.fn(async () => {
    throw new Error("unexpected handler call");
  });
  return {
    handlers: {
      getNodeTypeInventory: unimplemented,
      getCapabilities: unimplemented,
      listModels: unimplemented,
      listModelDownloads: unimplemented,
      startModelDownload: unimplemented,
      cancelModelDownload: unimplemented,
      preflightWorkflow: unimplemented,
      listWorkflowSummaries: unimplemented,
      getWorkflowInterfaces: unimplemented,
      getWorkflowInterface: unimplemented,
      uploadTemporaryAsset: unimplemented,
      ...overrides
    }
  } as unknown as SdkV1ImplementationBoundary;
}

describe("sdk-v1 routes header-sent safety", () => {
  it("returns 415 from preValidation without invoking the route handler or triggering ERR_HTTP_HEADERS_SENT when async onSend hooks exist", async () => {
    const preflightSpy = vi.fn(async () => ({ ok: true }));
    const onErrorSpy = vi.fn();
    const app = Fastify({ logger: false });

    app.addHook("onSend", async (_request, _reply, payload) => {
      await Promise.resolve();
      return payload;
    });
    app.addHook("onError", async (_request, _reply, error) => {
      onErrorSpy(error);
    });

    await app.register(sdkV1Routes, {
      apiOptions: {
        sdkV1Boundary: createTestBoundary({ preflightWorkflow: preflightSpy })
      } as unknown as SdkV1RouteApiOptions
    });
    await app.ready();

    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/sdk/v1/preflight",
        headers: { "content-type": "text/plain" },
        payload: "not-json"
      });

      expect(res.statusCode).toBe(415);
      expect(JSON.parse(res.body)).toEqual({
        code: "UNSUPPORTED_MEDIA_TYPE",
        message: "Content-Type must be application/json",
        retryable: false
      });
      expect(preflightSpy).not.toHaveBeenCalled();
      expect(onErrorSpy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns 400 from preValidation on invalid raw JSON body without invoking the route handler or triggering ERR_HTTP_HEADERS_SENT", async () => {
    const preflightSpy = vi.fn(async () => ({ ok: true }));
    const onErrorSpy = vi.fn();
    const app = Fastify({ logger: false });

    // Match server.ts raw-buffer JSON parser behavior.
    app.removeContentTypeParser("application/json");
    app.addContentTypeParser(
      "application/json",
      { parseAs: "buffer" },
      (_req, body, done) => {
        done(null, body);
      }
    );
    app.addHook("onSend", async (_request, _reply, payload) => {
      await Promise.resolve();
      return payload;
    });
    app.addHook("onError", async (_request, _reply, error) => {
      onErrorSpy(error);
    });

    await app.register(sdkV1Routes, {
      apiOptions: {
        sdkV1Boundary: createTestBoundary({ preflightWorkflow: preflightSpy })
      } as unknown as SdkV1RouteApiOptions
    });
    await app.ready();

    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/sdk/v1/preflight",
        headers: { "content-type": "application/json" },
        payload: "{invalid json"
      });

      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body)).toEqual({
        code: "INVALID_REQUEST",
        message: "Invalid JSON body",
        retryable: false
      });
      expect(preflightSpy).not.toHaveBeenCalled();
      expect(onErrorSpy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("guards setErrorHandler when headers were already sent", async () => {
    const onErrorErrors: Error[] = [];
    const app = Fastify({ logger: false });

    app.addHook("onError", async (_request, _reply, error) => {
      onErrorErrors.push(error);
    });
    app.addHook("onSend", async (_request, reply, payload) => {
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(200, { "content-type": "application/json" });
        reply.raw.end(payload as Buffer);
      }
      throw new Error("late onSend failure");
    });

    await app.register(sdkV1Routes, {
      apiOptions: {
        sdkV1Boundary: createTestBoundary({
          getCapabilities: vi.fn(async () => ({ version: "1" })) as unknown as SdkV1ImplementationBoundary["handlers"]["getCapabilities"]
        })
      } as unknown as SdkV1RouteApiOptions
    });
    await app.ready();

    try {
      const res = await app.inject({
        method: "GET",
        url: "/api/sdk/v1/capabilities"
      });

      expect(res.statusCode).toBe(200);
      expect(
        onErrorErrors.some((e) => (e as NodeJS.ErrnoException).code === "ERR_HTTP_HEADERS_SENT")
      ).toBe(false);
    } finally {
      await app.close();
    }
  });
});
