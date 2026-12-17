import { beforeEach, describe, expect, it, vi } from "vitest";
import { initTestDb, reservedSpendUsd } from "@nodetool-ai/models";
import { WebSocketClientSession } from "../src/websocket-client-session.js";

const userId = "credit-lifecycle";

function session() {
  const runner = new WebSocketClientSession({
    userId,
    resolveExecutor: () => ({
      async process() {
        return {};
      }
    }),
    beforeRunJob: async () => {
      expect(await reservedSpendUsd(userId)).toBe(1);
      throw new Error("setup failed");
    }
  });
  const gates = runner.jobs as unknown as {
    estimateNodetoolSpend(): {
      usesNodetool: boolean;
      estimatedUsd: number;
      models: string[];
    };
    admitQuotaRun(): Promise<boolean>;
  };
  vi.spyOn(gates, "estimateNodetoolSpend").mockReturnValue({
    usesNodetool: true,
    estimatedUsd: 1,
    models: []
  });
  vi.spyOn(runner, "send").mockResolvedValue(undefined);
  return { runner, gates };
}

describe("workflow credit reservations", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("releases a reservation when quota refuses the job", async () => {
    const { runner, gates } = session();
    vi.spyOn(gates, "admitQuotaRun").mockResolvedValue(false);
    await runner.jobs.runJob({
      job_id: "refused",
      graph: { nodes: [], edges: [] }
    });
    expect(await reservedSpendUsd(userId)).toBe(0);
  });

  it.each(["cancel", "disconnect"])(
    "releases queued estimates on %s",
    async (action) => {
      const { runner } = session();
      vi.spyOn(runner.jobs, "inFlightJobCount", "get").mockReturnValue(
        Infinity
      );
      await runner.jobs.runJob({
        job_id: "queued",
        graph: { nodes: [], edges: [] }
      });
      expect(await reservedSpendUsd(userId)).toBe(1);
      if (action === "cancel") {
        await runner.jobs.cancelJob("queued");
      } else {
        await runner.jobs.cancelAll();
      }
      expect(await reservedSpendUsd(userId)).toBe(0);
    }
  );

  it("releases the estimate on setup failure before registration", async () => {
    const { runner } = session();
    await runner.jobs.runJob({
      job_id: "failed",
      graph: { nodes: [], edges: [] }
    });
    expect(runner.send).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", error: "setup failed" })
    );
    expect(await reservedSpendUsd(userId)).toBe(0);
  });
});
