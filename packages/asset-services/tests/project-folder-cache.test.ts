import { afterEach, describe, expect, it } from "vitest";
import {
  createWorkspace,
  setProjectFolderResolver,
  type ProjectFolderResolution
} from "@nodetool-ai/runtime";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { requireProjectFolder } from "../src/project-asset-file.js";
import { withProjectFolderCache } from "../src/project-folder-cache.js";

afterEach(() => {
  setProjectFolderResolver(null);
});

function countingResolver(): { calls: string[] } {
  const calls: string[] = [];
  const storage = new InMemoryStorageAdapter();
  setProjectFolderResolver(
    async (projectId, userId): Promise<ProjectFolderResolution> => {
      calls.push(`${userId}/${projectId}`);
      return {
        ok: true,
        projectId: projectId ?? "personal",
        workspace: createWorkspace(storage, { prefix: `w/${projectId}` })
      };
    }
  );
  return { calls };
}

describe("withProjectFolderCache", () => {
  it("resolves each user's project folder once inside the scope", async () => {
    const { calls } = countingResolver();
    await withProjectFolderCache(async () => {
      const [a, b] = await Promise.all([
        requireProjectFolder("p1", "u1"),
        requireProjectFolder("p1", "u1")
      ]);
      expect(a.workspace).toBe(b.workspace);
      await requireProjectFolder("p2", "u1");
      await requireProjectFolder("p1", "u2");
    });
    expect(calls).toEqual(["u1/p1", "u1/p2", "u2/p1"]);
  });

  it("resolves afresh outside a scope and in each new scope", async () => {
    const { calls } = countingResolver();
    await requireProjectFolder("p1", "u1");
    await requireProjectFolder("p1", "u1");
    await withProjectFolderCache(() => requireProjectFolder("p1", "u1"));
    await withProjectFolderCache(() => requireProjectFolder("p1", "u1"));
    expect(calls).toHaveLength(4);
  });
});
