import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { filePendingStore, memoryPendingStore } from "../../src/providers/dreamina-pending.js";

const tempDirs: string[] = [];
const restoreModes: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nodetool-dreamina-pending-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (restoreModes.length > 0) {
    const dir = restoreModes.pop()!;
    try {
      chmodSync(dir, 0o755);
    } catch {
      // Ignore already-removed paths.
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("dreamina-pending", () => {
  describe("memoryPendingStore", () => {
    it("only deletes an entry when expectedSubmitId matches", () => {
      const store = memoryPendingStore();
      store.add("k1", { projectId: "p1", submitId: "sub-new" });

      store.remove("k1", "sub-old");
      expect(store.find("k1")).toMatchObject({ projectId: "p1", submitId: "sub-new" });

      store.remove("k1", "sub-new");
      expect(store.find("k1")).toBeNull();
    });
  });

  describe("filePendingStore", () => {
    it("returns null when the pending file does not exist and persists added jobs", () => {
      const filePath = join(makeTempDir(), "nested", "dreamina-pending.json");
      const store = filePendingStore(filePath);

      expect(store.find("missing")).toBeNull();

      store.add("job-1", { projectId: "canvas-1", submitId: "sub-1" });
      expect(store.find("job-1")).toMatchObject({ projectId: "canvas-1", submitId: "sub-1" });
    });

    it("throws an actionable error naming the path when the pending file contains corrupt JSON", () => {
      const filePath = join(makeTempDir(), "dreamina-pending.json");
      writeFileSync(filePath, "{corrupt json", "utf8");
      const store = filePendingStore(filePath);

      expect(() => store.find("job-1")).toThrow(filePath);
      expect(() => store.add("job-1", { projectId: "canvas-1", submitId: "sub-1" })).toThrow(filePath);
    });

    it("throws an actionable error naming the path when the pending file JSON is not an object", () => {
      const filePath = join(makeTempDir(), "dreamina-pending.json");
      writeFileSync(filePath, "[]", "utf8");
      const store = filePendingStore(filePath);

      expect(() => store.find("job-1")).toThrow(filePath);
    });

    it("throws an actionable error naming the path when the pending path cannot be read", () => {
      const dirAsFilePath = join(makeTempDir(), "not-a-file");
      mkdirSync(dirAsFilePath);
      const store = filePendingStore(dirAsFilePath);

      expect(() => store.find("job-1")).toThrow(dirAsFilePath);

      const blockingFile = join(makeTempDir(), "blocking-file");
      writeFileSync(blockingFile, "not a directory", "utf8");
      const nestedUnderFile = join(blockingFile, "dreamina-pending.json");
      expect(() => filePendingStore(nestedUnderFile).add("job-1", { projectId: "canvas-1", submitId: "sub-1" })).toThrow(nestedUnderFile);
    });

    it("throws from add() when writing the pending file fails", () => {
      // Unconditionally fails write() even when running as root: path is missing (ENOENT on read),
      // while the atomic temp target is occupied by a directory (EISDIR on writeFileSync).
      const dir = makeTempDir();
      const filePath = join(dir, "dreamina-pending.json");
      mkdirSync(`${filePath}.${process.pid}.tmp`);
      const store = filePendingStore(filePath);

      expect(() => store.add("job-1", { projectId: "canvas-1", submitId: "sub-1" })).toThrow(
        /Could not record Dreamina pending job before submit/
      );

      // Also verify an unwritable (0o555) directory when not running as root on POSIX.
      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        const readOnlyDir = join(makeTempDir(), "readonly");
        mkdirSync(readOnlyDir);
        chmodSync(readOnlyDir, 0o555);
        restoreModes.push(readOnlyDir);
        const readOnlyStore = filePendingStore(join(readOnlyDir, "dreamina-pending.json"));

        expect(() => readOnlyStore.add("job-1", { projectId: "canvas-1", submitId: "sub-1" })).toThrow(
          /Could not record Dreamina pending job before submit/
        );
      }
    });

    it("preserves a newer job when remove() receives an older expectedSubmitId", () => {
      const filePath = join(makeTempDir(), "dreamina-pending.json");
      const store = filePendingStore(filePath);

      store.add("job-1", { projectId: "canvas-1", submitId: "sub-1" });
      store.add("job-1", { projectId: "canvas-1", submitId: "sub-2" });

      store.remove("job-1", "sub-1");
      expect(store.find("job-1")).toMatchObject({ projectId: "canvas-1", submitId: "sub-2" });

      store.remove("job-1", "sub-2");
      expect(store.find("job-1")).toBeNull();
    });

    it("does not throw from remove() on cleanup failure", () => {
      const dirAsFilePath = join(makeTempDir(), "not-a-file");
      mkdirSync(dirAsFilePath);
      const store = filePendingStore(dirAsFilePath);

      expect(() => store.remove("job-1", "sub-1")).not.toThrow();
    });
  });
});
