// A fake daemon at the level of the client the sidecar holds: `daemon.status`
// answers while `up` is true and fails with the client's `offline` code
// otherwise. The store is a small fake of the port methods a test needs.
import { createServer } from "node:net";

import { DaemonError } from "@nodetool-ai/daemon-client";
import { GENERATION_STORE_METHODS } from "@nodetool-ai/generation-services";
import type { GenerationRecord, ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import type { DaemonLinkClient } from "../src/daemon-link.js";

export const TOKEN = "t".repeat(40);

export class FakeDaemon implements DaemonLinkClient {
  up = true;
  closed = false;
  readonly calls: string[] = [];

  async call(method: string): Promise<{ result: unknown }> {
    this.calls.push(method);
    if (!this.up) {
      throw new DaemonError("offline", "the connection to the NodeTool daemon was lost", { subject: "outcome_unknown" });
    }
    return { result: { ok: true } };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

/**
 * A store with every generation method the recovery worker requires. It has
 * no due attempt, `listGenerationsByRequestIds` answers `rows`, and every
 * other method fails.
 */
export function fakeStore(rows: GenerationRecord[] = []): ProcessingContextModelInterfaces {
  const store: Record<string, unknown> = {};
  for (const method of GENERATION_STORE_METHODS) {
    store[method] = async () => {
      throw new Error(`${method} is not in the fake store`);
    };
  }
  return {
    ...(store as ProcessingContextModelInterfaces),
    listDueGenerationAttempts: async () => [],
    listGenerationsByRequestIds: async ({ requestIds }) =>
      rows.filter((row) => row.request_id !== null && requestIds.includes(row.request_id))
  };
}

/** A loopback port that nothing listens on when this resolves. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Poll `check` until it is true or `timeoutMs` passes. */
export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("waitFor: timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export async function healthStatus(port: number): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  await response.arrayBuffer();
  return response.status;
}
