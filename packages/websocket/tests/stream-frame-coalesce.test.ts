import { describe, expect, it } from "vitest";
import { ProcessingContext } from "@nodetool-ai/runtime";
import {
  canMergeStreamFrames,
  drainMergedStreamFrames
} from "../src/lib/stream-frame-coalesce.js";

const chunk = (content: string, extra: Record<string, unknown> = {}) => ({
  type: "chunk",
  node_id: "n1",
  content,
  content_type: "text",
  done: false,
  ...extra
});

function queueOf(frames: Record<string, unknown>[]) {
  const ctx = new ProcessingContext({ jobId: "j" });
  for (const frame of frames) ctx.emit(frame as never);
  return ctx;
}

describe("drainMergedStreamFrames", () => {
  it("merges queued text chunks of one node and keeps the last done flag", () => {
    const ctx = queueOf([chunk("b"), chunk("c"), chunk("", { done: true })]);
    const merged = drainMergedStreamFrames(chunk("a"), ctx);
    expect(merged).toMatchObject({ content: "abc", done: true });
    expect(ctx.hasMessages()).toBe(false);
  });

  it("stops at a different node, a non-text chunk, or a frame of another type", () => {
    const ctx = queueOf([
      chunk("b"),
      chunk("x", { node_id: "n2" }),
      chunk("y")
    ]);
    expect(drainMergedStreamFrames(chunk("a"), ctx)).toMatchObject({
      content: "ab"
    });
    expect(ctx.peekMessage()).toMatchObject({ node_id: "n2" });
    expect(
      canMergeStreamFrames(chunk("a"), { ...chunk("b"), content_type: "audio" })
    ).toBe(false);
    expect(
      canMergeStreamFrames(chunk("a"), { type: "node_update", node_id: "n1" })
    ).toBe(false);
  });

  it("never merges past a done frame or across metadata", () => {
    expect(canMergeStreamFrames(chunk("a", { done: true }), chunk("b"))).toBe(
      false
    );
    expect(
      canMergeStreamFrames(
        chunk("a", { content_metadata: { media_generation: 1 } }),
        chunk("b")
      )
    ).toBe(false);
  });

  it("merges append output_update text of the same output only", () => {
    const update = (value: unknown, extra: Record<string, unknown> = {}) => ({
      type: "output_update",
      node_id: "n1",
      output_name: "text",
      disposition: "append",
      value,
      ...extra
    });
    expect(canMergeStreamFrames(update("a"), update("b"))).toBe(true);
    expect(canMergeStreamFrames(update("a"), update("b", { output_name: "o" }))).toBe(false);
    expect(canMergeStreamFrames(update("a"), update({ x: 1 }))).toBe(false);
    expect(
      canMergeStreamFrames(update("a"), update("b", { disposition: "replace" }))
    ).toBe(false);
  });

  it("leaves non-stream frames alone", () => {
    const frame = { type: "node_update", node_id: "n1" };
    const ctx = queueOf([chunk("b")]);
    expect(drainMergedStreamFrames(frame, ctx)).toBe(frame);
    expect(ctx.hasMessages()).toBe(true);
  });
});
