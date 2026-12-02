import { describe, it } from "vitest";
import { createFakeHost } from "../../src/fake-host.js";
import {
  HOST_CONTRACT_CASES,
  type HostContractFixture
} from "./cases.js";

async function createFakeFixture(): Promise<HostContractFixture> {
  const controller = new AbortController();
  const settings: Record<string, string> = {};
  const host = createFakeHost({
    userId: "user-1",
    projectId: "default",
    signal: controller.signal,
    settings,
    deniedRoots: ["project"]
  });

  return {
    host,
    expectedBackend: "fake",
    async seedSetting(key: string, value: string) {
      settings[key] = value;
    },
    async createFolder(name: string) {
      const folder = await host.storage.assets.put(new Uint8Array(0), {
        name,
        contentType: "folder"
      });
      return folder.id;
    },
    cancel() {
      controller.abort();
    },
    async invokeUnserved() {
      host.io.files("project");
    }
  };
}

describe("Host contract suite — fake", () => {
  for (const tc of HOST_CONTRACT_CASES) {
    it(tc.name, async () => {
      await tc.run(createFakeFixture);
    });
  }
});
