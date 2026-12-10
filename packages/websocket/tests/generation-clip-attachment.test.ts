/**
 * The clip of a generated take on the full server: `generate_media` with a
 * `timeline_context` records the take for its clip, and `attach_generation`
 * marks it attached and selected. Both run through the session's command
 * handlers on the Drizzle store, as the native and web timelines send them.
 */
import { unpack } from "msgpackr";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  GenerationAttachment,
  GenerationOutput,
  ModelObserver,
  Prediction,
  TimelineSequence,
  initTestDb
} from "@nodetool-ai/models";
import { BaseProvider, type ProviderCapability, type TextToImageParams } from "@nodetool-ai/runtime";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";

import {
  WebSocketClientSession,
  type WebSocketConnection,
  type WebSocketReceiveFrame
} from "../src/websocket-client-session.js";
import { projectWithFolder, useProjectFolders, type ProjectFolderFixture } from "./project-folder-fixture.js";

const USER = "1";
const PNG_1x1 = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196,
  137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 100, 248, 207, 0, 0, 0, 3, 1, 1, 0, 24, 221, 141, 180, 0, 0, 0, 0,
  73, 69, 78, 68, 174, 66, 96, 130
]);

class MockWebSocket implements WebSocketConnection {
  clientState: "connected" | "disconnected" = "connected";
  applicationState: "connected" | "disconnected" = "connected";
  sentBytes: Uint8Array[] = [];
  sentText: string[] = [];
  queue: WebSocketReceiveFrame[] = [];
  async accept(): Promise<void> {}
  async receive(): Promise<WebSocketReceiveFrame> {
    return this.queue.shift() ?? { type: "websocket.disconnect" };
  }
  async sendBytes(data: Uint8Array): Promise<void> {
    this.sentBytes.push(data);
  }
  async sendText(data: string): Promise<void> {
    this.sentText.push(data);
  }
  async close(): Promise<void> {
    this.clientState = "disconnected";
    this.applicationState = "disconnected";
  }
}

class ScriptedImageProvider extends BaseProvider {
  constructor() {
    super("scripted-image");
  }
  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["text_to_image"];
  }
  override async textToImages(_params: TextToImageParams, count: number): Promise<Uint8Array[]> {
    return Array.from({ length: count }, () => PNG_1x1);
  }
  async generateMessage(): Promise<never> {
    throw new Error("not a chat provider");
  }
  async *generateMessages(): AsyncGenerator<never> {
    throw new Error("not a chat provider");
  }
}

/** Send one RPC command through a session and answer its reply. */
async function rpc(command: string, requestId: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const ws = new MockWebSocket();
  const provider = new ScriptedImageProvider();
  const session = new WebSocketClientSession({
    resolveExecutor: () => ({ async process() { return {}; } }),
    resolveProvider: async () => provider,
    nodeRegistry: {
      listMetadata: () => [],
      has: () => false,
      resolve: () => ({ async process() { return {}; } }),
      getMetadata: () => undefined,
      createNodeValidator: () => () => undefined
    } as never,
    apiOptions: { metadataRoots: [], registry: {} as never, storage: {} } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => true
  });
  await session.connect(ws);
  ws.queue.push({ type: "websocket.message", text: JSON.stringify({ command, request_id: requestId, data }) });
  ws.queue.push({ type: "websocket.disconnect" });
  await session.receiveMessages();
  await session.disconnect();
  const replies = [...ws.sentBytes.map((bytes) => unpack(bytes)), ...ws.sentText.map((text) => JSON.parse(text))] as Array<
    Record<string, unknown>
  >;
  const reply = replies.find((frame) => frame.type === "rpc_response" && frame.request_id === requestId);
  if (!reply) throw new Error(`No RPC response for ${requestId}: ${JSON.stringify(replies)}`);
  return reply;
}

let folders: ProjectFolderFixture;

beforeEach(async () => {
  initTestDb();
  folders = await useProjectFolders([USER]);
});

afterEach(async () => {
  ModelObserver.clear();
  await folders.cleanup();
});

/** A timeline with one draft image clip, as the timeline makes one before it generates. */
async function draftClip(): Promise<{ sequenceId: string; clipId: string }> {
  const { project } = await projectWithFolder(USER, "Film");
  const clip = makeClip({
    id: "clip-1",
    trackId: "track-1",
    name: "draft",
    startMs: 0,
    durationMs: 2000,
    mediaType: "image",
    sourceType: "generated",
    status: "generating"
  });
  const sequence = await TimelineSequence.create({
    user_id: USER,
    project_id: project.id,
    name: "Cut",
    fps: 30,
    width: 160,
    height: 90,
    duration_ms: 2000,
    document: JSON.stringify({ tracks: [makeTrack({ id: "track-1", type: "video" })], clips: [clip], markers: [] })
  });
  return { sequenceId: sequence.id, clipId: clip.id };
}

describe("the clip of a generated take on the server", () => {
  it("records the take for its clip, and attach_generation marks it attached and selected", async () => {
    const { sequenceId, clipId } = await draftClip();

    const generated = await rpc("generate_media", "request-1", {
      mode: "image",
      provider: "scripted-image",
      model: "image-model",
      prompt: "a lighthouse at dusk",
      timeline_context: { sequence_id: sequenceId, target_clip_id: clipId }
    });
    expect(generated.error).toBeUndefined();
    const assetIds = (generated.result as { asset_ids: string[] }).asset_ids;
    expect(assetIds).toHaveLength(1);

    const [row] = await Prediction.byRequestIds(USER, ["request-1"]);
    expect(row).toMatchObject({ status: "completed", document_id: sequenceId });
    const [pending] = await GenerationAttachment.forTarget(USER, "timeline_clip", clipId);
    expect(pending).toMatchObject({ generation_id: row?.id, status: "pending", selected: false });
    const output = await GenerationOutput.get<GenerationOutput>(pending.output_id);
    expect(output).toMatchObject({ status: "ready", asset_id: assetIds[0] });

    const attached = await rpc("attach_generation", "attach-1", {
      target_type: "timeline_clip",
      target_id: clipId,
      request_id: "request-1",
      selected: true
    });
    expect(attached.result).toEqual({
      generation_id: row?.id,
      attachments: [expect.objectContaining({ id: pending.id, status: "attached", selected: true })]
    });
    expect(await GenerationAttachment.forTarget(USER, "timeline_clip", clipId)).toEqual([
      expect.objectContaining({ id: pending.id, status: "attached", selected: true })
    ]);
  });

  it("answers an error for a take the user does not have", async () => {
    const reply = await rpc("attach_generation", "attach-2", {
      target_type: "timeline_clip",
      target_id: "clip-1",
      request_id: "unknown"
    });
    expect(reply.error).toMatchObject({ message: "Generation not found" });
  });
});
