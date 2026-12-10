/**
 * `generateLoop`'s `rewriteMessages` hook: what a host returns replaces the
 * transcript for this turn and every later one, and `undefined` leaves it.
 * CodeAct's `edit_context` and meter ride on it.
 */
import { describe, it, expect } from "vitest";
import { ScriptedProvider } from "../src/providers/scripted-provider.js";
import type { Message, ProviderTool } from "../src/providers/types.js";

const TOOL: ProviderTool = {
  name: "noop",
  description: "",
  parameters: { type: "object", properties: {} }
};

describe("generateLoop rewriteMessages", () => {
  it("sends the rewritten transcript and carries it into later turns", async () => {
    const sentPerTurn: Message[][] = [];
    const provider = new ScriptedProvider([
      (messages) => {
        sentPerTurn.push([...messages]);
        return [{ type: "tool_call", name: "noop", args: {}, id: "c1" }];
      },
      (messages) => {
        sentPerTurn.push([...messages]);
        return [{ type: "tool_call", name: "noop", args: {}, id: "c2" }];
      },
      (messages) => {
        sentPerTurn.push([...messages]);
        return [{ type: "chunk", content: "done", done: true }];
      }
    ]);
    const seen: number[] = [];
    const loop = provider.generateLoop({
      messages: [{ role: "user", content: "go" }],
      model: "m",
      tools: [TOOL],
      maxIterations: 5,
      executeTool: async () => "big result",
      rewriteMessages: (messages) => {
        seen.push(messages.length);
        const last = messages[messages.length - 1];
        if (last?.role !== "tool") return undefined;
        return messages.map((m) =>
          m === last ? { ...m, content: `${String(m.content)} [stamp]` } : m
        );
      }
    });
    for await (const _ of loop) {
      // drain
    }
    // Before turn 1 nothing to stamp; before turn 2 the c1 result; before
    // turn 3 the c2 result, with c1's stamp still in place.
    expect(seen).toEqual([1, 3, 5]);
    expect(sentPerTurn[0]).toHaveLength(1);
    expect(sentPerTurn[1][2].content).toBe("big result [stamp]");
    expect(sentPerTurn[2][2].content).toBe("big result [stamp]");
    expect(sentPerTurn[2][4].content).toBe("big result [stamp]");
  });

  it("can drop messages for the rest of the loop", async () => {
    const lengths: number[] = [];
    const provider = new ScriptedProvider([
      (messages) => {
        lengths.push(messages.length);
        return [{ type: "tool_call", name: "noop", args: {}, id: "c1" }];
      },
      (messages) => {
        lengths.push(messages.length);
        return [{ type: "tool_call", name: "noop", args: {}, id: "c2" }];
      },
      (messages) => {
        lengths.push(messages.length);
        return [{ type: "chunk", content: "done", done: true }];
      }
    ]);
    let dropped = false;
    const loop = provider.generateLoop({
      messages: [{ role: "user", content: "go" }],
      model: "m",
      tools: [TOOL],
      maxIterations: 5,
      executeTool: async () => "r",
      rewriteMessages: (messages) => {
        if (dropped || messages.length < 3) return undefined;
        dropped = true;
        // Keep only the task message.
        return [messages[0]];
      }
    });
    for await (const _ of loop) {
      // drain
    }
    expect(lengths).toEqual([1, 1, 3]);
  });
});
