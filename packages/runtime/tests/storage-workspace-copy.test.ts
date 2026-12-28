/**
 * On an object store a workspace copies a file inside the store, so its bytes
 * never pass through the process. A store that cannot copy, or cannot find the
 * source, leaves the read and write path that always worked.
 */
import { describe, expect, it, vi } from "vitest";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { createWorkspace } from "../src/storage-workspace.js";

function storeWithCopy(answer: "copied" | "null") {
  const inner = new InMemoryStorageAdapter();
  const rawRetrieve = inner.retrieve.bind(inner);
  const copy = vi.fn(async (fromUri: string, toKey: string) => {
    if (answer === "null") return null;
    const bytes = await rawRetrieve(fromUri);
    return bytes ? inner.store(toKey, bytes) : null;
  });
  const retrieve = vi.spyOn(inner, "retrieve");
  const storeIfAbsent = vi.spyOn(inner, "storeIfAbsent");
  Object.assign(inner, { copy });
  return { inner, copy, retrieve, storeIfAbsent };
}

describe("workspace copy on an object store", () => {
  it("copies inside the store and reads no bytes", async () => {
    const { inner, copy, retrieve } = storeWithCopy("copied");
    const workspace = createWorkspace(inner);
    await workspace.write("a/clip.mp4", new Uint8Array([1, 2, 3]));
    retrieve.mockClear();

    await workspace.copy("a/clip.mp4", "b/clip.mp4");

    expect(copy).toHaveBeenCalledWith(
      inner.uriForKey("a/clip.mp4"),
      "b/clip.mp4"
    );
    expect(await workspace.read("b/clip.mp4")).toEqual(new Uint8Array([1, 2, 3]));
    // Only the check above read the copy.
    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it("falls back to read and write when the store copied nothing", async () => {
    const { inner, copy } = storeWithCopy("null");
    const workspace = createWorkspace(inner);
    await workspace.write("a.txt", "hello");
    await workspace.copy("a.txt", "b.txt");
    expect(copy).toHaveBeenCalledTimes(1);
    expect(await workspace.readText("b.txt")).toBe("hello");
  });

  it("still reports a missing source", async () => {
    const { inner } = storeWithCopy("null");
    const workspace = createWorkspace(inner);
    await expect(workspace.copy("none.txt", "b.txt")).rejects.toThrow(
      /does not exist/
    );
  });

  it("holds both ends to the workspace's containment rules", async () => {
    const { inner, copy } = storeWithCopy("copied");
    const workspace = createWorkspace(inner);
    await workspace.write("a.txt", "x");
    await expect(workspace.copy("a.txt", "../out.txt")).rejects.toThrow();
    await expect(workspace.copy("../a.txt", "b.txt")).rejects.toThrow();
    expect(copy).not.toHaveBeenCalled();
  });

  it("moves a single file inside the store and reads no bytes", async () => {
    const { inner, copy, retrieve } = storeWithCopy("copied");
    const workspace = createWorkspace(inner);
    await workspace.write("a/clip.mp4", new Uint8Array([1, 2, 3]));
    retrieve.mockClear();

    await workspace.move("a/clip.mp4", "b/clip.mp4");

    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy).toHaveBeenCalledWith(
      inner.uriForKey("a/clip.mp4"),
      "b/clip.mp4"
    );
    expect(await workspace.exists("a/clip.mp4")).toBe(false);
    expect(await workspace.read("b/clip.mp4")).toEqual(
      new Uint8Array([1, 2, 3])
    );
    // Only the check above read the moved file.
    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it("moves a directory via exclusive storeIfAbsent rather than unconditional copy", async () => {
    const { inner, copy, storeIfAbsent } = storeWithCopy("copied");
    const workspace = createWorkspace(inner);
    for (let i = 0; i < 6; i += 1) {
      await workspace.write(`Shots/s${i}.mp4`, new Uint8Array([i]));
    }
    storeIfAbsent.mockClear();

    await workspace.move("Shots", "Takes");

    expect(copy).not.toHaveBeenCalled();
    expect(storeIfAbsent).toHaveBeenCalledTimes(6);
    expect(await workspace.exists("Shots/s0.mp4")).toBe(false);
    expect(await workspace.read("Takes/s5.mp4")).toEqual(new Uint8Array([5]));
  });
});
