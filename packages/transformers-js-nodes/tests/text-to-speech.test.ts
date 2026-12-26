import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { TextToSpeechNode } from "../src/nodes/text-to-speech.js";
import { __setTransformersModuleForTesting } from "../src/transformers-base.js";

function stubTtsPipeline() {
  const pipelineFn = vi.fn(async () => ({
    audio: new Float32Array([0.1, -0.1, 0.2, -0.2]),
    sampling_rate: 16000
  }));
  __setTransformersModuleForTesting({
    pipeline: (async () => pipelineFn) as unknown as (
      task: string,
      model?: string,
      options?: Record<string, unknown>
    ) => Promise<unknown>
  });
  return pipelineFn;
}

describe("TextToSpeechNode speaker_embeddings SSRF protection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    __setTransformersModuleForTesting(null);
  });

  it("fetches public HTTPS speaker embeddings via safeFetch and passes Float32Array to pipeline", async () => {
    const pipelineFn = stubTtsPipeline();
    const expected = new Float32Array([0.25, -0.5, 0.75, 1.0]);
    const fetchMock = vi.fn(
      async () =>
        new Response(expected.buffer.slice(0), {
          status: 200,
          headers: { "content-length": String(expected.byteLength) }
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    const node = new TextToSpeechNode({
      text: "Hello world",
      model: { type: "tjs.text_to_speech", repo_id: "Xenova/speecht5_tts" },
      speaker_embeddings: "https://example.com/embeddings.bin"
    });

    const out = await node.process();

    expect(out.output.type).toBe("audio");
    expect(out.output.content_type).toBe("audio/wav");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.com/embeddings.bin",
      expect.objectContaining({ redirect: "manual" })
    );
    const [, opts] = pipelineFn.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>
    ];
    expect(opts.speaker_embeddings).toBeInstanceOf(Float32Array);
    expect(Array.from(opts.speaker_embeddings as Float32Array)).toEqual(
      Array.from(expected)
    );
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1:8080/speaker.bin",
    "https://localhost/speaker.bin",
    "https://10.0.0.1/speaker.bin"
  ])("blocks unsafe speaker_embeddings URL: %s", async (unsafeUrl) => {
    const pipelineFn = stubTtsPipeline();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const node = new TextToSpeechNode({
      text: "Hello",
      model: { type: "tjs.text_to_speech", repo_id: "Xenova/speecht5_tts" },
      speaker_embeddings: unsafeUrl
    });

    await expect(node.process()).rejects.toThrow(/unsafe URL/i);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(pipelineFn).not.toHaveBeenCalled();
  });

  it("blocks redirects from a public host to a private address", async () => {
    const pipelineFn = stubTtsPipeline();
    const fetchMock = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1:6379/secret" }
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    const node = new TextToSpeechNode({
      text: "Hello",
      model: { type: "tjs.text_to_speech", repo_id: "Xenova/speecht5_tts" },
      speaker_embeddings: "https://example.com/redirect"
    });

    await expect(node.process()).rejects.toThrow(/unsafe URL/i);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(pipelineFn).not.toHaveBeenCalled();
  });

  it("rejects oversized speaker embeddings by content-length and streamed bytes", async () => {
    stubTtsPipeline();
    const oversizedBytes = 1024 * 1024 + 4;

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array(8), {
            status: 200,
            headers: { "content-length": String(oversizedBytes) }
          })
      )
    );
    const byHeader = new TextToSpeechNode({
      text: "Hello",
      model: { type: "tjs.text_to_speech", repo_id: "Xenova/speecht5_tts" },
      speaker_embeddings: "https://example.com/huge-header.bin"
    });
    await expect(byHeader.process()).rejects.toThrow(/exceed maximum size/i);

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(600 * 1024));
                controller.enqueue(new Uint8Array(600 * 1024));
                controller.close();
              }
            }),
            { status: 200 }
          )
      )
    );
    const byStream = new TextToSpeechNode({
      text: "Hello",
      model: { type: "tjs.text_to_speech", repo_id: "Xenova/speecht5_tts" },
      speaker_embeddings: "https://example.com/huge-stream.bin"
    });
    await expect(byStream.process()).rejects.toThrow(/exceed maximum size/i);
  });

  it("rejects HTTP errors and non-float32-aligned embedding payloads", async () => {
    stubTtsPipeline();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Not Found", { status: 404, statusText: "Not Found" }))
    );
    const notFoundNode = new TextToSpeechNode({
      text: "Hello",
      model: { type: "tjs.text_to_speech", repo_id: "Xenova/speecht5_tts" },
      speaker_embeddings: "https://example.com/missing.bin"
    });
    await expect(notFoundNode.process()).rejects.toThrow(/404/);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    );
    const misalignedNode = new TextToSpeechNode({
      text: "Hello",
      model: { type: "tjs.text_to_speech", repo_id: "Xenova/speecht5_tts" },
      speaker_embeddings: "https://example.com/bad-size.bin"
    });
    await expect(misalignedNode.process()).rejects.toThrow(/multiple of 4 bytes/i);
  });

  it("forwards context.signal to safeFetch and skips fetching for non-SpeechT5 models", async () => {
    const pipelineFn = stubTtsPipeline();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const nonSpeechT5 = new TextToSpeechNode({
      text: "Bonjour",
      model: { type: "tjs.text_to_speech", repo_id: "Xenova/mms-tts-fra" },
      speaker_embeddings: "http://127.0.0.1/ignored"
    });
    await nonSpeechT5.process();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(pipelineFn.mock.calls[0]?.[1]).toEqual({});

    const controller = new AbortController();
    fetchMock.mockImplementationOnce(async () => {
      return new Response(new Float32Array([0.5, 0.5]).buffer, { status: 200 });
    });
    const speechT5 = new TextToSpeechNode({
      text: "Hello",
      model: { type: "tjs.text_to_speech", repo_id: "Xenova/speecht5_tts" },
      speaker_embeddings: "https://example.com/ok.bin"
    });
    await speechT5.process({ signal: controller.signal } as unknown as ProcessingContext);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.com/ok.bin",
      expect.objectContaining({ signal: controller.signal })
    );
  });
});
