import { expect, it } from "vitest";
import { WorkflowRunner } from "../src/runner.js";

it("echoes node properties on the terminal update only", async () => {
  const messages: Array<Record<string, unknown>> = [];
  const runner = new WorkflowRunner("props", {
    executionContext: {
      emit(message: Record<string, unknown>) {
        messages.push(message);
      }
    },
    resolveExecutor: () => ({
      async process() {
        return { output: 1 };
      }
    })
  });
  const result = await runner.run(
    { job_id: "props" },
    {
      nodes: [
        {
          id: "n",
          type: "test.Node",
          properties: { prompt: "a long prompt" },
          outputs: { output: "any" }
        }
      ],
      edges: []
    }
  );
  expect(result.status).toBe("completed");
  const updates = messages.filter(
    (m) => m.type === "node_update" && m.node_id === "n"
  );
  const running = updates.find((m) => m.status === "running");
  const completed = updates.find((m) => m.status === "completed");
  expect(running).toBeDefined();
  expect("properties" in (running ?? {})).toBe(false);
  expect(completed?.properties).toEqual({ prompt: "a long prompt" });
});
