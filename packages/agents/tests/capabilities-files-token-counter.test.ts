import { describe, expect, it } from "vitest";
import { StorageWorkspace, type ProcessingContext } from "@nodetool-ai/runtime";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { fileCapabilityRun } from "../src/capabilities/files.js";

describe("read_file size limit", () => {
  it("reads small files whole and cuts a long window at 100,000 characters", async () => {
    const workspace = new StorageWorkspace(new InMemoryStorageAdapter());
    // Only workspace access is needed for this file read.
    const context = { workspace } as unknown as ProcessingContext;
    const run = fileCapabilityRun(context);
    await workspace.write("small.txt", "hello world");
    expect(await run.invoke("read_file", { file_path: "small.txt" })).toBe("1\thello world");
    await workspace.write("large.txt", "界".repeat(120_000));
    const result = String(await run.invoke("read_file", { file_path: "large.txt" }));
    expect(result).toContain("[content truncated at 100000 characters");
    expect(result).toContain("界".repeat(100_000));
    expect(result).not.toContain("界".repeat(100_001));
  });
});
