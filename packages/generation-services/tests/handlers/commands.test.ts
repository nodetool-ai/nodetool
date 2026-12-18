import { describe, expect, it } from "vitest";

import {
  cancelGenerationsByRequestIds,
  lookupGenerations,
  parseGenerateMediaData,
  parseGenerateTextData,
  parseTranscribeAudioData,
  requestIdsOf
} from "../../src/index.js";
import { createMemoryPort } from "./memory-port.js";

const DEFAULTS = { provider: "default-provider", model: "default-model" };

describe("lookupGenerations", () => {
  it("answers the newest row per request id with its references and status", async () => {
    const memory = createMemoryPort();
    memory.addRow("u1", {
      id: "old",
      request_id: "r1",
      status: "failed",
      created_at: "2026-01-01T00:00:00.000Z"
    });
    memory.addRow("u1", {
      id: "new",
      request_id: "r1",
      status: "running",
      asset_ids: ["a1"],
      created_at: "2026-01-02T00:00:00.000Z",
      parameters: {
        media_edit_references: { referenceAssetIds: ["ref"], entityIds: [] },
        music_takes: [{ asset_id: "a1" }],
        timing: { queue_ms: 1, run_ms: 2 },
        music_status: "queued"
      }
    });
    memory.addRow("u1", {
      id: "odd",
      request_id: "r2",
      status: "submitting",
      created_at: "2025-12-31T00:00:00.000Z"
    });
    memory.addRow("u2", { id: "foreign", request_id: "r3", status: "completed" });

    const { generations } = await lookupGenerations(memory.port, "u1", [
      "r1",
      "r2",
      "r3"
    ]);

    expect(generations).toEqual([
      {
        request_id: "r1",
        generation_id: "new",
        status: "running",
        asset_ids: ["a1"],
        error: null,
        media_edit_references: { referenceAssetIds: ["ref"], entityIds: [] },
        music_takes: [{ asset_id: "a1" }],
        timing: { queue_ms: 1, run_ms: 2 },
        music_status: "queued"
      },
      // A status outside the public set reads as pending.
      {
        request_id: "r2",
        generation_id: "odd",
        status: "pending",
        asset_ids: [],
        error: null
      }
    ]);
  });

  it("reports the durable lifecycle columns and errors of a durable row", async () => {
    const memory = createMemoryPort();
    memory.addRow("u1", {
      id: "g1",
      request_id: "r1",
      status: "running",
      lifecycle_owner: "durable",
      submission_status: "submitted",
      provider_status: "succeeded",
      output_status: "ready",
      attachment_status: "none",
      metadata: { output_error: "late" }
    });

    const { generations } = await lookupGenerations(memory.port, "u1", ["r1"]);

    expect(generations[0]).toMatchObject({
      status: "completed",
      submission_status: "submitted",
      provider_status: "succeeded",
      output_status: "ready",
      attachment_status: "none",
      submission_error: null,
      output_error: "late"
    });
  });

  it("names the missing port method", async () => {
    await expect(lookupGenerations({}, "u1", ["r1"])).rejects.toThrow(
      /listGenerationsByRequestIds/
    );
  });
});

describe("cancelGenerationsByRequestIds", () => {
  it("records the intent on a durable row and closes a running legacy row", async () => {
    const memory = createMemoryPort();
    memory.addRow("u1", {
      id: "durable",
      request_id: "r1",
      status: "submitted",
      lifecycle_owner: "durable"
    });
    memory.addRow("u1", { id: "legacy", request_id: "r2", status: "running" });
    memory.addRow("u1", { id: "done", request_id: "r3", status: "completed" });

    const result = await cancelGenerationsByRequestIds(memory.port, "u1", [
      "r1",
      "r2",
      "r3"
    ]);

    expect(new Map(result.map((entry) => [entry.generation_id, entry.status]))).toEqual(
      new Map([
        ["durable", "cancellation_requested"],
        ["legacy", "closed"],
        ["done", "not_running"]
      ])
    );
    expect(memory.rows.get("durable")?.cancel_requested_at).toEqual(expect.any(String));
    expect(memory.rows.get("legacy")?.status).toBe("cancelled");
    expect(memory.rows.get("done")?.status).toBe("completed");
  });

  it("reads nothing more when no row matches", async () => {
    const memory = createMemoryPort();
    await expect(cancelGenerationsByRequestIds(memory.port, "u1", ["r1"])).resolves.toEqual([]);
    expect(memory.calls).toEqual(["listGenerationsByRequestIds"]);
  });
});

describe("payload parsers", () => {
  it("reads request ids, distinct and non-empty for a cancel", () => {
    expect(requestIdsOf({ request_ids: ["a", 1, "a", ""] })).toEqual(["a", "a", ""]);
    expect(requestIdsOf({ request_ids: ["a", 1, "a", ""] }, { distinct: true })).toEqual(["a"]);
    expect(requestIdsOf({})).toEqual([]);
  });

  it("puts the system prompt first and narrows max_tokens", () => {
    expect(
      parseGenerateTextData({ prompt: "Hi", system: " Be brief ", max_tokens: 1.5 }, DEFAULTS)
    ).toEqual({
      provider: "default-provider",
      model: "default-model",
      messages: [
        { role: "system", content: "Be brief" },
        { role: "user", content: "Hi" }
      ],
      maxTokens: undefined,
      schema: undefined,
      schemaName: "result",
      schemaDescription: "Answer with the requested structure."
    });
    expect(
      parseGenerateTextData(
        { messages: [{ role: "user", content: "Q" }], system: "S", max_tokens: 64 },
        DEFAULTS
      ).messages
    ).toEqual([
      { role: "system", content: "S" },
      { role: "user", content: "Q" }
    ]);
  });

  it("reads a video edit with its source window and references", () => {
    const request = parseGenerateMediaData(
      {
        mode: "video_edit",
        provider: "fal_ai",
        model: "edit",
        prompt: "Keep it",
        source_asset_id: "src",
        reference_asset_ids: ["ref"],
        thread_id: "",
        source_context: {
          sequence_id: "seq",
          clip_id: "clip",
          source_asset_id: "src",
          source_take_id: "take",
          source_start_ms: 0,
          source_end_ms: 4000,
          timeline_start_ms: 0,
          timeline_duration_ms: 4000,
          speed_multiplier: 1
        }
      },
      DEFAULTS
    );
    expect(request).toMatchObject({
      mode: "video_edit",
      provider: "fal_ai",
      sourceAssetId: "src",
      referenceAssetIds: ["ref"],
      threadId: undefined,
      sourceContext: {
        sequenceId: "seq",
        clipId: "clip",
        sourceTakeId: "take",
        timelineDurationMs: 4000
      }
    });
  });

  it("falls back to image mode and drops an incomplete source window", () => {
    const request = parseGenerateMediaData(
      { mode: "hologram", source_context: { sequence_id: "seq" } },
      DEFAULTS
    );
    expect(request.mode).toBe("image");
    expect(request.sourceContext).toBeUndefined();
  });

  it("refuses a reference the command schema refuses", () => {
    expect(() =>
      parseGenerateMediaData({ mode: "video_edit", reference_asset_ids: [""] }, DEFAULTS)
    ).toThrow();
  });

  it("reads a transcription request", () => {
    expect(parseTranscribeAudioData({ asset_id: "a", language: "de" }, DEFAULTS)).toEqual({
      provider: "default-provider",
      model: "default-model",
      assetId: "a",
      language: "de"
    });
  });

  it("parses storyboard batch_id and storyboard_id while ignoring client batch_scope", () => {
    const request = parseGenerateMediaData(
      {
        mode: "image",
        prompt: "Shot 1",
        batch_id: "  batch-42  ",
        storyboard_id: "  board-7  ",
        batch_scope: "storyboard:other-user:other-board:hijack"
      },
      DEFAULTS
    );
    expect(request.batchId).toBe("batch-42");
    expect(request.storyboardId).toBe("board-7");
    expect("batchScope" in request).toBe(false);
    expect("batch_scope" in request).toBe(false);

    const blank = parseGenerateMediaData(
      { mode: "image", prompt: "Solo", batch_id: "   ", storyboard_id: "" },
      DEFAULTS
    );
    expect(blank.batchId).toBeUndefined();
    expect(blank.storyboardId).toBeUndefined();
  });
});
