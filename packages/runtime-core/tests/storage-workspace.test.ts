import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FileStorageAdapter, InMemoryStorageAdapter } from "@nodetool-ai/storage";

import {
  createLocalWorkspace,
  createWorkspace,
  WorkspacePathError,
  WorkspaceReservedPathError
} from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("StorageWorkspace workspace/ prefix containment and normalization", () => {
  it("enforces symlink containment under a directory named workspace", async () => {
    const root = await makeTempDir("rc-ws-root-");
    const outside = await makeTempDir("rc-ws-outside-");
    await writeFile(join(outside, "secret.txt"), "do not touch");

    const wsDir = join(root, "workspace");
    await mkdir(wsDir, { recursive: true });
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await symlink(outside, join(wsDir, "escape"), linkType);

    const workspace = createLocalWorkspace(root);

    await expect(workspace.list("./workspace/escape")).rejects.toThrow(
      WorkspacePathError
    );
    await expect(workspace.deleteAll("./workspace/escape")).rejects.toThrow(
      WorkspacePathError
    );
    await expect(workspace.mkdir("./workspace/escape/created")).rejects.toThrow(
      WorkspacePathError
    );

    expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe(
      "do not touch"
    );
    await expect(stat(join(outside, "created"))).rejects.toThrow();
  });

  it("enforces nested-folder isolation under a directory named workspace", async () => {
    const root = await makeTempDir("rc-ws-nested-");
    const nestedDir = join(root, "workspace", "subproject");
    await mkdir(join(nestedDir, ".nodetool"), { recursive: true });
    await writeFile(join(nestedDir, "owned.txt"), "child project");

    const workspace = createLocalWorkspace(root);

    await expect(workspace.list("./workspace/subproject")).rejects.toThrow(
      WorkspaceReservedPathError
    );
    await expect(workspace.deleteAll("./workspace/subproject")).rejects.toThrow(
      WorkspaceReservedPathError
    );
    await expect(
      workspace.mkdir("./workspace/subproject/extra")
    ).rejects.toThrow(WorkspaceReservedPathError);

    expect(await readFile(join(nestedDir, "owned.txt"), "utf8")).toBe(
      "child project"
    );
  });

  it("supports list, mkdir, deleteAll, and writeNew under a real workspace/ directory", async () => {
    const root = await makeTempDir("rc-ws-real-");
    const local = createLocalWorkspace(root);
    const virtual = createWorkspace(new InMemoryStorageAdapter());

    for (const workspace of [local, virtual]) {
      await workspace.mkdir("./workspace");
      await workspace.write("./workspace/a.txt", "alpha");
      expect(
        await workspace.writeNew("./workspace/b.txt", "beta", "text/plain", {
          stagingName: ".b.tmp"
        })
      ).toBe(true);
      expect(await workspace.readText("./workspace/b.txt")).toBe("beta");

      const entries = await workspace.list("./workspace");
      expect(entries.map((e) => e.path)).toEqual([
        "workspace/a.txt",
        "workspace/b.txt"
      ]);

      await expect(
        workspace.writeNew("./workspace/c.txt", "x", undefined, {
          stagingName: ".nodetool"
        })
      ).rejects.toThrow(WorkspaceReservedPathError);

      for (const bad of ["", ".", "..", "sub/x.tmp", "sub\\x.tmp"]) {
        await expect(
          workspace.writeNew("./workspace/c.txt", "x", undefined, {
            stagingName: bad
          })
        ).rejects.toThrow(WorkspacePathError);
      }

      expect(await workspace.deleteAll("./workspace")).toBe(2);
      expect(await workspace.list("./workspace")).toEqual([]);
    }
  });

  it("moves directories and stages files under workspace/ without stripping the prefix twice", async () => {
    const root = await makeTempDir("rc-ws-move-prefix-");
    const local = createLocalWorkspace(root);
    const virtual = createWorkspace(new InMemoryStorageAdapter());

    for (const workspace of [local, virtual]) {
      await workspace.write("a.txt", "root-file");
      await workspace.write("./workspace/src/a.txt", "nested-file");

      await workspace.move("./workspace/src", "./workspace/dst");
      expect(await workspace.readText("./workspace/dst/a.txt")).toBe(
        "nested-file"
      );
      expect(await workspace.readText("a.txt")).toBe("root-file");
      expect(await workspace.exists("./workspace/src/a.txt")).toBe(false);

      await workspace.move("./workspace", "renamed");
      expect(await workspace.readText("renamed/dst/a.txt")).toBe("nested-file");
      expect(await workspace.stat("./workspace")).toBeNull();

      await workspace.move("renamed", "./workspace");
      expect(await workspace.readText("./workspace/dst/a.txt")).toBe(
        "nested-file"
      );
    }

    // Virtual materialize must read `workspace/dst/a.txt`, not `dst/a.txt`.
    await virtual.write("dst/a.txt", "wrong-file");
    const staged = await virtual.materialize("./workspace/dst/a.txt");
    try {
      expect(await readFile(staged, "utf8")).toBe("nested-file");
    } finally {
      await virtual.cleanupScratch?.();
    }
  });
});

describe("StorageWorkspace.move same-file and case-only behavior", () => {
  it("preserves a file when from and to resolve to the same key", async () => {
    const root = await makeTempDir("rc-ws-same-file-");
    const local = createLocalWorkspace(root);
    const virtual = createWorkspace(new InMemoryStorageAdapter());

    for (const workspace of [local, virtual]) {
      await workspace.write("notes.md", "keep me");
      await workspace.move("notes.md", "notes.md");
      await workspace.move("notes.md", "/workspace/notes.md");
      await workspace.move("sub/../notes.md", "workspace/notes.md");
      expect(await workspace.readText("notes.md")).toBe("keep me");

      await workspace.write("./workspace/notes.md", "keep nested");
      await workspace.move("./workspace/notes.md", "workspace/workspace/notes.md");
      expect(await workspace.readText("./workspace/notes.md")).toBe("keep nested");

      await expect(workspace.move("notes.md", "../escape.md")).rejects.toThrow(
        WorkspacePathError
      );
      await expect(
        workspace.move("notes.md", ".nodetool/notes.md")
      ).rejects.toThrow(WorkspaceReservedPathError);
      expect(await workspace.readText("notes.md")).toBe("keep me");
    }
  });

  it("renames a local file in place on case-only moves without deleting it", async () => {
    const root = await makeTempDir("rc-ws-case-file-");
    const workspace = createLocalWorkspace(root);

    await workspace.write("Notes.md", "content");
    await workspace.move("Notes.md", "notes.md");
    expect(await workspace.readText("notes.md")).toBe("content");

    await workspace.write("sub/Draft.md", "draft");
    await workspace.move("sub/Draft.md", "Sub/draft.md");
    expect(await workspace.readText("Sub/draft.md")).toBe("draft");
  });

  it("refuses case-only directory rename on virtual workspace when destination exists", async () => {
    const workspace = createWorkspace(new InMemoryStorageAdapter());
    await workspace.write("Shots/a.txt", "upper");
    await workspace.write("shots/b.txt", "lower");

    await expect(workspace.move("Shots", "shots")).rejects.toThrow(
      /already exists/
    );
    expect(await workspace.readText("Shots/a.txt")).toBe("upper");
    expect(await workspace.readText("shots/b.txt")).toBe("lower");

    await workspace.move("Shots", "SHOTS");
    expect(await workspace.readText("SHOTS/a.txt")).toBe("upper");
    expect(await workspace.stat("Shots")).toBeNull();
  });

  it("refuses case-only directory rename on case-sensitive local filesystem when destination exists", async () => {
    const root = await makeTempDir("rc-ws-case-dir-");
    const workspace = createLocalWorkspace(root);

    await workspace.write("Shots/a.txt", "upper");
    await mkdir(join(root, "shots"), { recursive: true });

    const upperStat = await stat(join(root, "Shots"), { bigint: true });
    const lowerStat = await stat(join(root, "shots"), { bigint: true });
    const isCaseSensitive =
      upperStat.dev !== lowerStat.dev || upperStat.ino !== lowerStat.ino;

    if (isCaseSensitive) {
      // Destination is a distinct existing (empty) directory: must be rejected.
      await expect(workspace.move("Shots", "shots")).rejects.toThrow(
        /already exists/
      );
      expect(await workspace.readText("Shots/a.txt")).toBe("upper");

      // Destination does not exist: case-only rename succeeds.
      await workspace.move("Shots", "SHOTS");
      expect(await workspace.readText("SHOTS/a.txt")).toBe("upper");
      expect(await workspace.stat("Shots")).toBeNull();
    } else {
      // Case-insensitive filesystem: same (dev, ino) allows in-place rename.
      await workspace.move("Shots", "shots");
      expect(await workspace.readText("shots/a.txt")).toBe("upper");
    }
  });
});

describe("createWorkspace with leading-slash prefix", () => {
  it("resolves localDir inside FileStorageAdapter.rootDir", async () => {
    const root = await makeTempDir("rc-ws-prefix-");
    const storage = new FileStorageAdapter(root);

    const leading = createWorkspace(storage, { prefix: "/workspaces/u1" });
    expect(leading.localDir).toBe(resolve(root, "workspaces/u1"));

    await leading.write("note.txt", "scoped");
    expect(
      await readFile(join(root, "workspaces", "u1", "note.txt"), "utf8")
    ).toBe("scoped");
    expect(await leading.readText("note.txt")).toBe("scoped");

    const multiSlash = createWorkspace(storage, { prefix: "///a/b/" });
    expect(multiSlash.localDir).toBe(resolve(root, "a/b"));
  });
});
