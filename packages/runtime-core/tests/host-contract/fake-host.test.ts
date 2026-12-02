import { describe, expect, it } from "vitest";
import { createFakeHost } from "../../src/fake-host.js";
import { isHostError } from "../../src/host.js";
import {
  HOST_CONTRACT_CASES,
  type HostContractFixture
} from "./cases.js";

const FAKE_FETCH_URL = "https://host-contract.example/ping";

async function createFakeFixture(): Promise<HostContractFixture> {
  const controller = new AbortController();
  const settings: Record<string, string> = {};
  const host = createFakeHost({
    userId: "user-1",
    projectId: "default",
    signal: controller.signal,
    settings,
    deniedRoots: ["project"],
    fetchHandler: async (url) => {
      if (url === FAKE_FETCH_URL) {
        return new Response("pong-ok", { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }
  });

  return {
    host,
    expectedBackend: "fake",
    fetchUrl: FAKE_FETCH_URL,
    fetchExpectedBody: "pong-ok",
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

  it("db.entities round trip: create, get, list filters, update, delete", async () => {
    const host = createFakeHost({ userId: "user-1", projectId: "default" });
    const img = await host.storage.assets.put(new Uint8Array([137, 80, 78, 71]), {
      name: "hero.png",
      contentType: "image/png"
    });
    const created = await host.db.entities.create({
      kind: "character",
      name: "Nova",
      descriptor: "Red jacket, silver goggles",
      imageAssetId: img.id,
      tags: ["lead", "sci-fi"]
    });
    expect(created.id).toBe(img.id);
    expect(created.kind).toBe("character");
    expect(created.name).toBe("Nova");
    expect(JSON.parse(JSON.stringify(created))).toEqual(created);

    const fetched = await host.db.entities.get(created.id);
    expect(fetched?.name).toBe("Nova");

    const filtered = await host.db.entities.list({
      kind: "character",
      tags: ["lead"],
      nameContains: "nov"
    });
    expect(filtered.rows.map((r) => r.id)).toContain(created.id);

    const updated = await host.db.entities.update(created.id, {
      descriptor: "Blue jacket, silver goggles",
      tags: ["lead"]
    });
    expect(updated.descriptor).toBe("Blue jacket, silver goggles");

    await host.db.entities.delete(created.id);
    expect(await host.db.entities.get(created.id)).toBeNull();
    // Underlying image asset remains intact when untagged.
    expect(await host.db.assets.get(img.id)).not.toBeNull();
  });

  it("io.fetch throws not_granted when fetchHandler is omitted", async () => {
    const host = createFakeHost({ userId: "user-1" });
    let caught: unknown = null;
    try {
      await host.io.fetch("https://host-contract.example/ping");
    } catch (err) {
      caught = err;
    }
    expect(isHostError(caught)).toBe(true);
    if (isHostError(caught)) {
      expect(caught.code).toBe("not_granted");
      expect(caught.backend).toBe("fake");
      expect(caught.message).toContain("fake");
    }
  });
});
