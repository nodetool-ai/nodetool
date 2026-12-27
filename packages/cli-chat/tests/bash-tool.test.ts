import { describe, expect, it } from "vitest";
import { tmpdir } from "node:os";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { BashTool } from "../src/bash-tool.js";

function contextWithSignal(signal: AbortSignal): ProcessingContext {
  return { signal } as unknown as ProcessingContext;
}

describe("BashTool", () => {
  it("runs a command and captures stdout and exit code", async () => {
    const tool = new BashTool(tmpdir());
    const controller = new AbortController();
    const result = (await tool.process(contextWithSignal(controller.signal), {
      command: "printf 'hello'"
    })) as { stdout: string; exit_code: number | null; timed_out: boolean };

    expect(result.stdout).toBe("hello");
    expect(result.exit_code).toBe(0);
    expect(result.timed_out).toBe(false);
  });

  it("rejects immediately with AbortError when the context signal is already aborted", async () => {
    const tool = new BashTool(tmpdir());
    const controller = new AbortController();
    controller.abort("cancelled before start");

    await expect(
      tool.process(contextWithSignal(controller.signal), {
        command: "sleep 30"
      })
    ).rejects.toMatchObject({
      name: "AbortError",
      message: "cancelled before start"
    });
  });

  it("kills a running child process and rejects with AbortError when context.signal aborts", async () => {
    const tool = new BashTool(tmpdir());
    const controller = new AbortController();
    const started = Date.now();
    const pending = tool.process(contextWithSignal(controller.signal), {
      command: "sleep 30",
      timeout_ms: 60_000
    });

    setTimeout(() => controller.abort(), 50);

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
