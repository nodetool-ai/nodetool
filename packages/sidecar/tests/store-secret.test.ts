import { DaemonError } from "@nodetool-ai/daemon-client";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";
import { describe, expect, it } from "vitest";

import { storeSecret } from "../src/composition.js";

function storeOf(getSecret: (args: { userId: string; key: string }) => Promise<string | null>): ProcessingContextModelInterfaces {
  return { getSecret } as unknown as ProcessingContextModelInterfaces;
}

describe("storeSecret", () => {
  it("answers null for a stored value that does not decrypt", async () => {
    const secret = storeSecret(
      storeOf(async ({ key }) => {
        if (key === "REPLICATE_API_TOKEN") {
          throw new DaemonError("corrupt", "the stored value of REPLICATE_API_TOKEN does not decrypt with the master key");
        }
        return "comfy-key";
      }),
      "1"
    );
    await expect(secret("REPLICATE_API_TOKEN")).resolves.toBeNull();
    await expect(secret("COMFY_API_KEY")).resolves.toBe("comfy-key");
  });

  it("passes other daemon errors through", async () => {
    const secret = storeSecret(
      storeOf(async () => {
        throw new DaemonError("timeout", "the daemon did not answer in time");
      }),
      "1"
    );
    await expect(secret("COMFY_API_KEY")).rejects.toThrow("did not answer in time");
  });
});
