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
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FileStorageAdapter,
  InMemoryStorageAdapter,
  S3Error,
  S3StorageAdapter,
  type StorageAdapter
} from "@nodetool-ai/storage";

import {
  createLocalWorkspace,
  createWorkspace,
  observeWorkspace,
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
    expect(leading.localDir).toBe(resolve(storage.rootDir, "workspaces/u1"));

    await leading.write("note.txt", "scoped");
    expect(
      await readFile(join(root, "workspaces", "u1", "note.txt"), "utf8")
    ).toBe("scoped");
    expect(await leading.readText("note.txt")).toBe("scoped");

    const multiSlash = createWorkspace(storage, { prefix: "///a/b/" });
    expect(multiSlash.localDir).toBe(resolve(storage.rootDir, "a/b"));
  });
});

function makeInMemoryS3Adapter(prefix?: string): S3StorageAdapter {
  const objects = new Map<string, Uint8Array>();
  return new S3StorageAdapter({
    bucket: "test-bucket",
    prefix,
    client: {
      async putObject(input) {
        if (input.ifNoneMatch === "*" && objects.has(input.key)) {
          throw new S3Error("PreconditionFailed", "Precondition Failed", 412);
        }
        objects.set(input.key, new Uint8Array(input.body));
        return {};
      },
      async getObject(input) {
        const body = objects.get(input.key);
        if (!body) {
          const err = Object.assign(new Error("NoSuchKey"), {
            name: "S3Error",
            code: "NoSuchKey",
            statusCode: 404
          });
          throw err;
        }
        return { body: new Uint8Array(body) };
      },
      async headObject(input) {
        const body = objects.get(input.key);
        if (!body) {
          const err = Object.assign(new Error("NotFound"), {
            name: "S3Error",
            code: "NotFound",
            statusCode: 404
          });
          throw err;
        }
        return { contentLength: body.byteLength };
      },
      async deleteObject(input) {
        objects.delete(input.key);
      },
      async copyObject(input) {
        const body = objects.get(input.sourceKey);
        if (!body) {
          const err = Object.assign(new Error("NoSuchKey"), {
            name: "S3Error",
            code: "NoSuchKey",
            statusCode: 404
          });
          throw err;
        }
        objects.set(input.key, new Uint8Array(body));
      },
      async listObjectsV2(input) {
        const p = input.prefix ?? "";
        const matching = [...objects.entries()].filter(([k]) => k.startsWith(p));
        if (!input.delimiter) {
          return {
            contents: matching.map(([key, body]) => ({
              key,
              size: body.byteLength,
              lastModified: new Date(1)
            })),
            commonPrefixes: [],
            isTruncated: false
          };
        }
        const contents: Array<{ key: string; size: number; lastModified: Date }> = [];
        const common = new Set<string>();
        for (const [key, body] of matching) {
          const rest = key.slice(p.length);
          const idx = rest.indexOf(input.delimiter);
          if (idx >= 0) {
            common.add(`${p}${rest.slice(0, idx + 1)}`);
          } else {
            contents.push({ key, size: body.byteLength, lastModified: new Date(1) });
          }
        }
        return {
          contents,
          commonPrefixes: [...common],
          isTruncated: false
        };
      }
    }
  });
}

describe("StorageWorkspace sibling prefix isolation (ASTRA-PKG-CORE-1)", () => {
  it("preserves sibling paths on deleteAll and move across local, memory, and S3 adapters", async () => {
    const root = await makeTempDir("rc-ws-sibling-");
    const workspaces = [
      createLocalWorkspace(root),
      createWorkspace(new InMemoryStorageAdapter()),
      createWorkspace(makeInMemoryS3Adapter()),
      createWorkspace(makeInMemoryS3Adapter(), { prefix: "workspaces/u1" })
    ];

    for (const workspace of workspaces) {
      await workspace.write("art/image.png", "art-img");
      await workspace.write("artwork/image.png", "artwork-img");
      await workspace.write("art-backup.zip", "backup-zip");

      await workspace.move("art", "moved-art");
      expect(await workspace.readText("moved-art/image.png")).toBe("art-img");
      expect(await workspace.stat("art")).toBeNull();
      expect(await workspace.readText("artwork/image.png")).toBe("artwork-img");
      expect(await workspace.readText("art-backup.zip")).toBe("backup-zip");

      await workspace.write("art/second.png", "art-second");
      expect(await workspace.deleteAll("art")).toBe(1);
      expect(await workspace.stat("art")).toBeNull();
      expect(await workspace.readText("artwork/image.png")).toBe("artwork-img");
      expect(await workspace.readText("art-backup.zip")).toBe("backup-zip");
      expect(await workspace.readText("moved-art/image.png")).toBe("art-img");
    }
  });

  it("ignores leaked sibling entries returned by a buggy adapter during deleteAll and move", async () => {
    const inner = new InMemoryStorageAdapter();
    const leaky: StorageAdapter = {
      store: (k, d, ct) => inner.store(k, d, ct),
      storeIfAbsent: (k, d, ct) => inner.storeIfAbsent(k, d, ct),
      retrieve: (u) => inner.retrieve(u),
      exists: (u) => inner.exists(u),
      uriForKey: (k) => inner.uriForKey(k),
      delete: (u) => inner.delete(u),
      stat: (u) => inner.stat(u),
      statStrict: (u) => inner.statStrict(u),
      localPath: (u) => inner.localPath(u),
      async list(prefix, opts) {
        if (!opts?.delimiter && prefix === "art/") {
          // Simulate a broken backend that stripped the trailing slash.
          const all = await inner.list("");
          return {
            entries: all.entries.filter((e) => e.key.startsWith("art")),
            commonPrefixes: []
          };
        }
        return inner.list(prefix, opts);
      }
    };
    const workspace = createWorkspace(leaky);
    await workspace.write("art/image.png", "art-img");
    await workspace.write("artwork/image.png", "artwork-img");
    await workspace.write("art-backup.zip", "backup-zip");

    await workspace.move("art", "moved");
    expect(await workspace.readText("moved/image.png")).toBe("art-img");
    expect(await workspace.readText("artwork/image.png")).toBe("artwork-img");
    expect(await workspace.readText("art-backup.zip")).toBe("backup-zip");

    await workspace.write("art/again.png", "art-again");
    expect(await workspace.deleteAll("art")).toBe(1);
    expect(await workspace.readText("artwork/image.png")).toBe("artwork-img");
    expect(await workspace.readText("art-backup.zip")).toBe("backup-zip");
  });
});

describe("StorageWorkspace virtual directory move atomicity (ASTRA-PKG-CORE-6 & ASTRA-R2-PKG-5)", () => {
  it("retains all source files, rolls back partial destination copies, and settles in-flight copies on failure", async () => {
    const inner = new InMemoryStorageAdapter();
    let failStoreFor: string | null = "dst/f2.txt";
    let slowStoreResolved = false;
    const adapter: StorageAdapter = {
      store: (k, d, ct) => inner.store(k, d, ct),
      async storeIfAbsent(k, d, ct) {
        if (k === "dst/f1.txt") {
          // Resolve slower than f2's rejection in the same batch.
          await new Promise((r) => setTimeout(r, 30));
          slowStoreResolved = true;
        }
        if (failStoreFor && k === failStoreFor) {
          throw new Error("simulated S3 outage");
        }
        return inner.storeIfAbsent(k, d, ct);
      },
      retrieve: (u) => inner.retrieve(u),
      exists: (u) => inner.exists(u),
      uriForKey: (k) => inner.uriForKey(k),
      list: (p, o) => inner.list(p, o),
      delete: (u) => inner.delete(u),
      deleteIfMatch: (u, expected) => inner.deleteIfMatch(u, expected),
      stat: (u) => inner.stat(u),
      statStrict: (u) => inner.statStrict(u),
      localPath: (u) => inner.localPath(u)
    };

    const workspace = createWorkspace(adapter);
    for (let i = 1; i <= 6; i++) {
      await workspace.write(`src/f${i}.txt`, `payload-${i}`);
    }

    const deleteSpy = vi.spyOn(adapter, "deleteIfMatch");
    await expect(workspace.move("src", "dst")).rejects.toThrow(
      /simulated S3 outage/
    );

    // Every in-flight write in the batch must have settled before move() rejected.
    expect(slowStoreResolved).toBe(true);
    // No source object was deleted; only destination copies were rolled back.
    for (const [deletedUri] of deleteSpy.mock.calls) {
      expect(deletedUri).not.toContain("/src/");
    }
    for (let i = 1; i <= 6; i++) {
      expect(await workspace.readText(`src/f${i}.txt`)).toBe(`payload-${i}`);
    }
    // Destination must be empty so a retry succeeds cleanly.
    expect(await workspace.stat("dst")).toBeNull();

    failStoreFor = null;
    await workspace.move("src", "dst");
    expect(await workspace.stat("src")).toBeNull();
    for (let i = 1; i <= 6; i++) {
      expect(await workspace.readText(`dst/f${i}.txt`)).toBe(`payload-${i}`);
    }
  });

  it("ASTRA-R2-PKG-5: never overwrites or deletes a concurrent destination write arriving during move or rollback", async () => {
    // Case A: concurrent writer creates dst/f1.txt after dst check, before storeIfAbsent.
    const innerA = new InMemoryStorageAdapter();
    let injectedA = false;
    const adapterA: StorageAdapter = {
      store: (k, d, ct) => innerA.store(k, d, ct),
      async storeIfAbsent(k, d, ct) {
        if (!injectedA && k === "dst/f1.txt") {
          injectedA = true;
          await innerA.store("dst/f1.txt", new TextEncoder().encode("other-writer-A"));
        }
        return innerA.storeIfAbsent(k, d, ct);
      },
      retrieve: (u) => innerA.retrieve(u),
      exists: (u) => innerA.exists(u),
      uriForKey: (k) => innerA.uriForKey(k),
      list: (p, o) => innerA.list(p, o),
      delete: (u) => innerA.delete(u),
      deleteIfMatch: (u, expected) => innerA.deleteIfMatch(u, expected),
      stat: (u) => innerA.stat(u),
      statStrict: (u) => innerA.statStrict(u),
      localPath: (u) => innerA.localPath(u)
    };
    const wsA = createWorkspace(adapterA);
    await wsA.write("src/f1.txt", "src-1");
    await wsA.write("src/f2.txt", "src-2");
    await expect(wsA.move("src", "dst")).rejects.toThrow(/already exists/i);
    expect(await wsA.readText("dst/f1.txt")).toBe("other-writer-A");
    expect(await wsA.readText("src/f1.txt")).toBe("src-1");
    expect(await wsA.readText("src/f2.txt")).toBe("src-2");

    // Case B: concurrent writer replaces dst/f1.txt after we copied it, while dst/f2.txt fails.
    const innerB = new InMemoryStorageAdapter();
    const adapterB: StorageAdapter = {
      store: (k, d, ct) => innerB.store(k, d, ct),
      async storeIfAbsent(k, d, ct) {
        if (k === "dst/f2.txt") {
          // Overwrite dst/f1.txt right before f2 fails.
          await innerB.store("dst/f1.txt", new TextEncoder().encode("other-writer-B"));
          throw new Error("f2 write failure");
        }
        return innerB.storeIfAbsent(k, d, ct);
      },
      retrieve: (u) => innerB.retrieve(u),
      exists: (u) => innerB.exists(u),
      uriForKey: (k) => innerB.uriForKey(k),
      list: (p, o) => innerB.list(p, o),
      delete: (u) => innerB.delete(u),
      deleteIfMatch: (u, expected) => innerB.deleteIfMatch(u, expected),
      stat: (u) => innerB.stat(u),
      statStrict: (u) => innerB.statStrict(u),
      localPath: (u) => innerB.localPath(u)
    };
    const wsB = createWorkspace(adapterB);
    await wsB.write("src/f1.txt", "src-1");
    await wsB.write("src/f2.txt", "src-2");
    await expect(wsB.move("src", "dst")).rejects.toThrow(/incomplete rollback.*dst\/f1\.txt/i);
    expect(await wsB.readText("dst/f1.txt")).toBe("other-writer-B");
    expect(await wsB.readText("src/f1.txt")).toBe("src-1");
    expect(await wsB.readText("src/f2.txt")).toBe("src-2");
  });

  it("ASTRA-R2-PKG-4: observeWorkspace forwards readStrict, readTextStrict, and statStrict", async () => {
    const inner = new InMemoryStorageAdapter();
    const failingAdapter: StorageAdapter = {
      store: (k, d, ct) => inner.store(k, d, ct),
      storeIfAbsent: (k, d, ct) => inner.storeIfAbsent(k, d, ct),
      retrieve: async () => null,
      exists: () => Promise.resolve(false),
      uriForKey: (k) => inner.uriForKey(k),
      list: (p, o) => inner.list(p, o),
      delete: (u) => inner.delete(u),
      stat: async () => null,
      statStrict: async () => {
        throw new Error("simulated strict stat failure");
      },
      localPath: (u) => inner.localPath(u)
    };
    const observed = observeWorkspace(createWorkspace(failingAdapter), () => {});
    expect(typeof observed.readStrict).toBe("function");
    expect(typeof observed.readTextStrict).toBe("function");
    expect(typeof observed.statStrict).toBe("function");
    await expect(observed.readStrict!("doc.txt")).rejects.toThrow(/simulated strict stat failure/);
    await expect(observed.statStrict!("doc.txt")).rejects.toThrow(/simulated strict stat failure/);
  });
});
