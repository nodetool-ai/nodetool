import { describe, expect, it } from "vitest";
import { readBoundedResponseBytes } from "../src/external-media-fetch.js";

function streamOf(...parts: Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    }
  });
  return new Response(stream);
}

describe("readBoundedResponseBytes", () => {
  it("concatenates chunks under the limit", async () => {
    const out = await readBoundedResponseBytes(
      streamOf(new Uint8Array([1, 2]), new Uint8Array([3])),
      10
    );
    expect([...out]).toEqual([1, 2, 3]);
  });

  it("rejects a declared Content-Length over the limit with the label", async () => {
    const response = new Response("x", {
      headers: { "content-length": "99" }
    });
    await expect(
      readBoundedResponseBytes(response, 10, "Together asset")
    ).rejects.toThrow("Together asset exceeds 10-byte limit (99 bytes)");
  });

  it("cancels a stream that overruns the limit", async () => {
    await expect(
      readBoundedResponseBytes(
        streamOf(new Uint8Array(6), new Uint8Array(6)),
        10,
        "Model response"
      )
    ).rejects.toThrow("Model response exceeds 10-byte limit");
  });

  it("defaults the label to external media", async () => {
    await expect(
      readBoundedResponseBytes(streamOf(new Uint8Array(11)), 10)
    ).rejects.toThrow("External media response exceeds 10-byte limit");
  });
});
