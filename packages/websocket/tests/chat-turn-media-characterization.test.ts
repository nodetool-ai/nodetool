/**
 * Characterization of every `media_generation` route: the exact frames each
 * mode sends, the exact arguments each provider method receives, and where a
 * Stop or a newer message cuts the turn off.
 */
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  beforeAll,
  vi
} from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initTestDb, Message } from "@nodetool-ai/models";
import { ProcessingContext } from "@nodetool-ai/runtime";
import {
  makeChatTurnHarness,
  fakeProvider,
  type ChatTurnHarness,
  type FakeProviderShape
} from "./chat-turn-test-harness.js";
import type { ChatTurnDeps } from "../src/session/chat-turn.js";

/** Preset settings to inject: the shipped catalogue sets none. */
const presetSettings = vi.hoisted(() => ({
  value: {} as Record<string, string | number>
}));
vi.mock("../src/session/media-generation.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/session/media-generation.js")
  >()),
  mediaPresetSettings: () => presetSettings.value
}));

beforeAll(() => {
  process.env.ASSET_FOLDER = mkdtempSync(
    join(tmpdir(), "chat-turn-media-char-")
  );
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CLIP = new Uint8Array([3, 3, 3]);

type Calls = Array<[string, ...unknown[]]>;

/** Provider double that records the arguments of every media call. */
function recordingProvider(
  calls: Calls,
  during: () => void = () => {}
): FakeProviderShape {
  const record =
    <T>(name: string, result: T) =>
    async (...args: unknown[]): Promise<T> => {
      calls.push([name, ...args]);
      during();
      return result;
    };
  return {
    textToImages: record("textToImages", [PNG, PNG]),
    imageToImages: record("imageToImages", [PNG]),
    textToVideo: record("textToVideo", PNG),
    imageToVideo: record("imageToVideo", PNG),
    referenceToVideo: record("referenceToVideo", PNG),
    textToSpeechEncoded: record("textToSpeechEncoded", {
      data: new Uint8Array([1, 2, 3]),
      mimeType: "audio/mpeg"
    }),
    ...({
      videoToVideo: record("videoToVideo", PNG),
      extendVideo: record("extendVideo", PNG),
      textToMusic: record("textToMusic", {
        data: new Uint8Array([1, 2, 3, 4]),
        mimeType: "audio/mpeg"
      })
    } as FakeProviderShape)
  };
}

function harnessFor(
  calls: Calls,
  deps: Partial<ChatTurnDeps> = {},
  during?: () => void
): ChatTurnHarness {
  return makeChatTurnHarness({
    session: {
      resolveProvider: async () =>
        fakeProvider(recordingProvider(calls, during))
    },
    deps
  });
}

/** Replace the values that differ from run to run. */
function stable(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, entry) => {
      if (key === "asset_id") return "<asset>";
      if (key === "signal") return "<signal>";
      if (key === "id" && /^[0-9a-f]{32}$/.test(String(entry))) return "<id>";
      if (entry === undefined) return "<undefined>";
      if (entry instanceof Uint8Array) return Array.from(entry).join(",");
      return entry;
    })
  );
}

const attached: Partial<ChatTurnDeps> = {
  resolveReferenceMediaBytes: async () => ({
    images: [PNG, new Uint8Array()],
    videos: [CLIP]
  })
};

const MODES: Array<
  [string, Record<string, unknown>, Partial<ChatTurnDeps>]
> = [
  [
    "text to image",
    { mode: "image", width: 512, height: 256, variations: "2.9" },
    {}
  ],
  [
    "image with references",
    { mode: "image", width: 512, variations: -4 },
    attached
  ],
  [
    "image edit",
    {
      mode: "image_edit",
      width: 640,
      height: 480,
      strength: 0.5,
      num_inference_steps: 20,
      variations: "many"
    },
    attached
  ],
  ["image edit without controls", { mode: "image_edit" }, attached],
  [
    "text to video",
    {
      mode: "video",
      aspect_ratio: "16:9",
      resolution: "720p",
      duration: 4,
      num_inference_steps: 12
    },
    {}
  ],
  [
    "video from a source image",
    { mode: "video" },
    { resolveSourceImageBytes: async () => PNG }
  ],
  [
    "image to video",
    { mode: "image_to_video", aspect_ratio: "1:1", duration: 3 },
    { resolveSourceImageBytes: async () => PNG }
  ],
  [
    "reference to video",
    { mode: "reference_to_video", resolution: "1080p" },
    attached
  ],
  ["retake", { mode: "retake" }, attached],
  [
    "retake without reference images",
    { mode: "retake" },
    {
      resolveReferenceMediaBytes: async () => ({ images: [], videos: [CLIP] })
    }
  ],
  ["extend", { mode: "extend", duration: -1 }, attached],
  ["speech", { mode: "audio", audio_format: "OGG" }, {}],
  ["music", { mode: "music" }, {}]
];

describe("media generation frames and provider calls", () => {
  beforeEach(() => {
    initTestDb();
  });

  it.each(MODES)("%s", async (name, media, deps) => {
    const calls: Calls = [];
    const harness = harnessFor(calls, deps);
    const generations = vi.spyOn(
      ProcessingContext.prototype,
      "runGenerationWith"
    );
    await harness.handler.handleChatMessage({
      thread_id: `t-${name.replaceAll(" ", "-")}`,
      content: "a red fox",
      media_generation: { provider: "mock", model: "m-1", ...media }
    });
    expect(stable(harness.session.messages)).toMatchSnapshot("frames");
    expect(stable(calls)).toMatchSnapshot("provider calls");
    expect(
      stable(
        generations.mock.calls.map(([request]) => ({
          capability: request.capability,
          params: request.params,
          persist: request.persist
        }))
      )
    ).toMatchSnapshot("generation requests");
    generations.mockRestore();
  });
});

describe("media generation preset settings", () => {
  beforeEach(() => {
    initTestDb();
    presetSettings.value = {
      seed: 7,
      aspect_ratio: "4:3",
      resolution: "2k",
      duration_seconds: 9
    };
  });

  afterEach(() => {
    presetSettings.value = {};
  });

  it.each(MODES)("%s", async (name, media, deps) => {
    const calls: Calls = [];
    const harness = harnessFor(calls, deps);
    await harness.handler.handleChatMessage({
      thread_id: `t-${name.replaceAll(" ", "-")}`,
      content: "a red fox",
      media_generation: { provider: "mock", model: "m-1", ...media }
    });
    expect(stable(calls)).toMatchSnapshot("provider calls");
  });
});

describe("media generation cancellation", () => {
  beforeEach(() => {
    initTestDb();
  });

  async function assistantRows(threadId: string): Promise<number> {
    const [rows] = await Message.paginate(threadId, { limit: 10 });
    return rows.filter((row) => row.role === "assistant").length;
  }

  function doneChunks(harness: ChatTurnHarness): number {
    return harness.session
      .messagesOfType("chunk")
      .filter((chunk) => chunk.done === true).length;
  }

  function turn(threadId: string, media: Record<string, unknown>) {
    return {
      thread_id: threadId,
      content: "a red fox",
      media_generation: { provider: "mock", model: "m-1", ...media }
    };
  }

  it.each(MODES)(
    "%s: a Stop during the provider call delivers nothing",
    async (_name, media, deps) => {
      const calls: Calls = [];
      const controller = new AbortController();
      const harness = harnessFor(calls, deps, () => controller.abort());
      await harness.handler.handleChatMessage(
        turn("t-stop", media),
        undefined,
        controller.signal
      );
      expect(calls).toHaveLength(1);
      expect(doneChunks(harness)).toBe(0);
      expect(await assistantRows("t-stop")).toBe(0);
      expect(harness.session.messagesOfType("error")).toHaveLength(0);
    }
  );

  it.each(MODES)(
    "%s: a newer message during the provider call delivers nothing",
    async (_name, media, deps) => {
      const calls: Calls = [];
      let harness: ChatTurnHarness | null = null;
      harness = harnessFor(calls, deps, () => harness?.handler.beginTurn());
      const first = harness.handler.beginTurn();
      await harness.handler.handleChatMessage(
        turn("t-newer", media),
        first.seq
      );
      expect(calls).toHaveLength(1);
      expect(doneChunks(harness)).toBe(0);
      expect(await assistantRows("t-newer")).toBe(0);
    }
  );

  it("image_edit: a newer message while the source resolves skips the provider", async () => {
    const calls: Calls = [];
    let harness: ChatTurnHarness | null = null;
    harness = harnessFor(calls, {
      resolveReferenceMediaBytes: async () => {
        harness?.handler.beginTurn();
        return { images: [PNG], videos: [] };
      }
    });
    const first = harness.handler.beginTurn();
    await harness.handler.handleChatMessage(
      turn("t-early", { mode: "image_edit" }),
      first.seq
    );
    expect(calls).toHaveLength(0);
    expect(doneChunks(harness)).toBe(0);
  });

  it("image: a newer message while the progress chunk sends skips the provider", async () => {
    const calls: Calls = [];
    const harness = harnessFor(calls);
    const send = harness.session.send.bind(harness.session);
    harness.session.send = (message) => {
      if (message.type === "chunk") harness.handler.beginTurn();
      return send(message);
    };
    const first = harness.handler.beginTurn();
    await harness.handler.handleChatMessage(
      turn("t-progress", { mode: "image" }),
      first.seq
    );
    expect(calls).toHaveLength(0);
  });

  it("does nothing at all for a turn that is already stale", async () => {
    const calls: Calls = [];
    const harness = harnessFor(calls);
    const first = harness.handler.beginTurn();
    harness.handler.beginTurn();
    await harness.handler.handleChatMessage(
      turn("t-stale", { mode: "image" }),
      first.seq
    );
    expect(calls).toHaveLength(0);
    expect(harness.session.messages).toHaveLength(0);
  });
});
