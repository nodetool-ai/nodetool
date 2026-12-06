import { describe, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import { askLine, PromptInputEndedError } from "../src/commands/output.js";

function streams(): { input: PassThrough; output: PassThrough } {
  const output = new PassThrough();
  output.resume();
  return { input: new PassThrough(), output };
}

describe("askLine", () => {
  it("resolves to the line typed", async () => {
    const { input, output } = streams();
    const answer = askLine("Host: ", { input, output, terminal: false });
    input.write("example.com\n");
    await expect(answer).resolves.toBe("example.com");
  });

  it("rejects when input ends before a line arrives", async () => {
    const { input, output } = streams();
    const answer = askLine("Host: ", { input, output, terminal: false });
    input.end();
    await expect(answer).rejects.toBeInstanceOf(PromptInputEndedError);
  });

  it("calls onInterrupt on Ctrl-C instead of leaving the question pending", async () => {
    const { input, output } = streams();
    const onInterrupt = vi.fn();
    const answer = askLine("Delete? [y/N] ", {
      input,
      output,
      terminal: true,
      onInterrupt
    });
    input.write("\x03");
    await expect(answer).rejects.toThrow("Prompt interrupted");
    expect(onInterrupt).toHaveBeenCalledOnce();
  });

  it("rejects on Ctrl-D at an empty terminal prompt", async () => {
    const { input, output } = streams();
    const answer = askLine("Host: ", { input, output, terminal: true });
    input.write("\x04");
    await expect(answer).rejects.toBeInstanceOf(PromptInputEndedError);
  });
});
