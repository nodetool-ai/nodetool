import { afterEach, describe, expect, it, vi } from "vitest";
import { closeDb, initTestDb } from "../src/db.js";
import {
  getFolderLockOps,
  setDefaultFolderLockOps,
  withFolderLockOps,
  type FolderLockOps
} from "../src/document-file-sync.js";
import { syncCommittedDocumentFile } from "../src/committed-document.js";
import { Script, emptyScriptDocument, setScriptFileSync } from "../src/script.js";

function makeStubOps(label: string): FolderLockOps & { label: string } {
  return {
    label,
    openExclusive: vi.fn(),
    link: vi.fn(),
    readlink: vi.fn(),
    rmdir: vi.fn()
  };
}

describe("FolderLockOps scoping", () => {
  afterEach(async () => {
    setDefaultFolderLockOps(null);
    setScriptFileSync(null);
    await closeDb();
  });

  it("returns null by default and falls back to setDefaultFolderLockOps", () => {
    expect(getFolderLockOps()).toBeNull();
    const fallback = makeStubOps("default");
    setDefaultFolderLockOps(fallback);
    expect(getFolderLockOps()).toBe(fallback);
    setDefaultFolderLockOps(null);
    expect(getFolderLockOps()).toBeNull();
  });

  it("scopes FolderLockOps across awaits with withFolderLockOps and restores afterward", async () => {
    const fallback = makeStubOps("default");
    const scoped = makeStubOps("scoped");
    const inner = makeStubOps("inner");
    setDefaultFolderLockOps(fallback);

    const seen: (FolderLockOps | null)[] = [];
    await withFolderLockOps(scoped, async () => {
      seen.push(getFolderLockOps());
      await Promise.resolve();
      seen.push(getFolderLockOps());
      await withFolderLockOps(inner, async () => {
        await Promise.resolve();
        seen.push(getFolderLockOps());
      });
      seen.push(getFolderLockOps());
    });

    expect(seen).toEqual([scoped, scoped, inner, scoped]);
    expect(getFolderLockOps()).toBe(fallback);
  });

  it("passes folderLockOps into syncCommittedDocumentFile for the document file sync", async () => {
    initTestDb();
    const script = await Script.insertNew({
      user_id: "u1",
      project_id: "default",
      name: "Lock Test",
      document: JSON.stringify(emptyScriptDocument())
    });
    expect(script).not.toBeNull();

    const ops = makeStubOps("save-host");
    let observedOps: FolderLockOps | null = null;
    setScriptFileSync({
      async saved() {
        await Promise.resolve();
        observedOps = getFolderLockOps();
      },
      async deleted() {},
      async deleting(_row, remove) {
        return remove();
      },
      async leaving() {
        return null;
      }
    });

    await syncCommittedDocumentFile("script", script!.id, null, ops);
    expect(observedOps).toBe(ops);
    expect(getFolderLockOps()).toBeNull();
  });

  it("does not construct AsyncLocalStorage at module import time", async () => {
    const constructed = vi.fn();
    vi.resetModules();
    vi.doMock("node:async_hooks", () => ({
      AsyncLocalStorage: class UnavailableAsyncLocalStorage {
        constructor() {
          constructed();
          throw new Error("node:async_hooks.AsyncLocalStorage is unavailable");
        }
      }
    }));

    try {
      const mod = await import("../src/document-file-sync.js");
      expect(constructed).not.toHaveBeenCalled();
      expect(mod.getFolderLockOps()).toBeNull();
      const fallback = makeStubOps("quickjs-default");
      mod.setDefaultFolderLockOps(fallback);
      expect(mod.getFolderLockOps()).toBe(fallback);
      mod.setDefaultFolderLockOps(null);
      expect(constructed).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock("node:async_hooks");
      vi.resetModules();
    }
  });
});
