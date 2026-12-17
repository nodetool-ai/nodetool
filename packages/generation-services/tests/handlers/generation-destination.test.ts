import { describe, expect, it } from "vitest";

import {
  attachGeneration,
  destinationOf,
  parseAttachGenerationData,
  recordGenerationDestination
} from "../../src/index.js";
import { createMemoryPort, type MemoryPort } from "./memory-port.js";

const USER = "u1";
const CLIP = { targetType: "timeline_clip", targetId: "clip-1" };

/** A completed ledger take of the clip's timeline, with one asset. */
function take(memory: MemoryPort, id: string, requestId: string, assetId: string) {
  return memory.addRow(USER, {
    id,
    provider: "kie",
    request_id: requestId,
    document_id: "timeline-1",
    status: "completed",
    asset_ids: [assetId]
  });
}

const attachmentsOf = (memory: MemoryPort) =>
  [...memory.attachments.values()].map((attachment) => ({
    generation_id: attachment.generation_id,
    status: attachment.status,
    selected: attachment.selected
  }));

describe("destinationOf", () => {
  it("names the clip a request targets, after an explicit destination and a clip edit", () => {
    const explicit = { target_type: "image_document", target_id: "doc-1" };
    expect(destinationOf({ mode: "image", destination: explicit })).toBe(explicit);
    expect(
      destinationOf({
        mode: "video_edit",
        sourceContext: { sequenceId: "timeline-1", clipId: "clip-0" },
        timelineContext: { sequenceId: "timeline-1", targetClipId: "clip-1" }
      })
    ).toEqual({ document_id: "timeline-1", target_type: "timeline_clip", target_id: "clip-0", selected: false });
    expect(
      destinationOf({ mode: "video", timelineContext: { sequenceId: "timeline-1", targetClipId: "clip-1" } })
    ).toEqual({ document_id: "timeline-1", target_type: "timeline_clip", target_id: "clip-1", selected: false });
    expect(destinationOf({ mode: "image", timelineContext: { sequenceId: "timeline-1" } })).toBeUndefined();
  });
});

describe("attachGeneration", () => {
  it("records an older take and marks it attached", async () => {
    const memory = createMemoryPort();
    take(memory, "a".repeat(32), "request-1", "asset-1");

    const result = await attachGeneration(memory.port, USER, { ...CLIP, requestId: "request-1" });

    expect(result.generation_id).toBe("a".repeat(32));
    expect(result.attachments).toEqual([
      expect.objectContaining({ generation_id: "a".repeat(32), status: "attached", selected: false })
    ]);
    expect([...memory.outputs.values()]).toEqual([expect.objectContaining({ status: "ready", asset_id: "asset-1" })]);
  });

  it("selects one take of a clip and clears the selection of the others", async () => {
    const memory = createMemoryPort();
    const first = take(memory, "a".repeat(32), "request-1", "asset-1");
    const second = take(memory, "b".repeat(32), "request-2", "asset-2");
    await recordGenerationDestination(memory.port, USER, first.id, {
      target_type: "timeline_clip",
      target_id: "clip-1"
    });

    await attachGeneration(memory.port, USER, { ...CLIP, generationId: first.id, selected: true });
    await attachGeneration(memory.port, USER, { ...CLIP, generationId: second.id, selected: true });

    expect(attachmentsOf(memory)).toEqual([
      { generation_id: first.id, status: "attached", selected: false },
      { generation_id: second.id, status: "attached", selected: true }
    ]);

    // A repeat writes no second row.
    await attachGeneration(memory.port, USER, { ...CLIP, generationId: second.id, selected: true });
    expect(memory.attachments.size).toBe(2);
  });

  it("clears the selection of a clip when the request names no take", async () => {
    const memory = createMemoryPort();
    const first = take(memory, "a".repeat(32), "request-1", "asset-1");
    await attachGeneration(memory.port, USER, { ...CLIP, generationId: first.id, selected: true });

    const result = await attachGeneration(memory.port, USER, CLIP);

    expect(result).toEqual({ generation_id: null, attachments: [] });
    expect(attachmentsOf(memory)).toEqual([{ generation_id: first.id, status: "attached", selected: false }]);
  });

  it("refuses a take the user does not own, or one with no media", async () => {
    const memory = createMemoryPort();
    take(memory, "a".repeat(32), "request-1", "asset-1");
    memory.addRow(USER, { id: "c".repeat(32), request_id: "request-3", status: "failed" });

    await expect(attachGeneration(memory.port, "u2", { ...CLIP, requestId: "request-1" })).rejects.toThrow(
      "Generation not found"
    );
    await expect(attachGeneration(memory.port, USER, { ...CLIP, requestId: "request-3" })).rejects.toThrow(
      "no media"
    );
    expect(memory.attachments.size).toBe(0);
  });
});

describe("parseAttachGenerationData", () => {
  it("reads the wire payload and refuses one with no target", () => {
    expect(
      parseAttachGenerationData({
        target_type: "timeline_clip",
        target_id: "clip-1",
        request_id: "request-1",
        selected: true
      })
    ).toEqual({ targetType: "timeline_clip", targetId: "clip-1", requestId: "request-1", selected: true });
    expect(() => parseAttachGenerationData({ target_type: "timeline_clip" })).toThrow("Invalid attach_generation data");
  });
});
