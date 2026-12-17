import { describe, expect, it } from "vitest";
import { ProcessingContext } from "../src/context.js";
import type { ProcessingMessage } from "@nodetool-ai/protocol";

const chunk = (i: number): ProcessingMessage =>
  ({ type: "chunk", content: String(i), content_type: "text" }) as ProcessingMessage;

describe("ProcessingContext message queue", () => {
  it("pops in order, peeks without consuming, and reports emptiness", () => {
    const ctx = new ProcessingContext({ jobId: "j" });
    expect(ctx.hasMessages()).toBe(false);
    expect(ctx.popMessage()).toBeUndefined();
    ctx.emit(chunk(1));
    ctx.emit(chunk(2));
    expect((ctx.peekMessage() as { content: string }).content).toBe("1");
    expect((ctx.popMessage() as { content: string }).content).toBe("1");
    expect(ctx.getMessages()).toHaveLength(1);
    expect((ctx.popMessage() as { content: string }).content).toBe("2");
    expect(ctx.hasMessages()).toBe(false);
  });

  it("drains a deep backlog quickly and keeps order across compaction", () => {
    const ctx = new ProcessingContext({ jobId: "j" });
    const total = 60_000;
    for (let i = 0; i < total; i++) ctx.emit(chunk(i));
    const started = performance.now();
    for (let i = 0; i < total; i++) {
      // Interleave getMessages to exercise compaction against the head index.
      if (i % 20_000 === 10_000) {
        expect(ctx.getMessages()).toHaveLength(total - i);
      }
      expect((ctx.popMessage() as { content: string }).content).toBe(String(i));
    }
    expect(ctx.hasMessages()).toBe(false);
    // `Array.shift()` took seconds at this depth.
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("popMessageAsync waits for a message and clearMessages resets the head", async () => {
    const ctx = new ProcessingContext({ jobId: "j" });
    const pending = ctx.popMessageAsync();
    ctx.emit(chunk(7));
    expect(((await pending) as { content: string }).content).toBe("7");
    ctx.emit(chunk(8));
    ctx.clearMessages();
    expect(ctx.hasMessages()).toBe(false);
  });
});
