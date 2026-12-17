import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isCreatableWithinRoot,
  isEditTargetWithinRoot,
  isRealPathWithinRoot
} from "../src/workspace-paths.js";

let base: string;
let root: string;
let outside: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "ws-paths-"));
  root = join(base, "root");
  outside = join(base, "outside");
  await mkdir(root);
  await mkdir(outside);
  await writeFile(join(outside, "secret.txt"), "x");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("isRealPathWithinRoot", () => {
  it("accepts the root and plain descendants", async () => {
    await writeFile(join(root, "a.txt"), "x");
    expect(await isRealPathWithinRoot(root, root)).toBe(true);
    expect(await isRealPathWithinRoot(root, join(root, "a.txt"))).toBe(true);
  });

  it("accepts entries whose name starts with two dots", async () => {
    await mkdir(join(root, "..cache"));
    await writeFile(join(root, "..cache", "a.txt"), "x");
    await writeFile(join(root, "..hidden"), "x");
    expect(await isRealPathWithinRoot(root, join(root, "..cache"))).toBe(true);
    expect(await isRealPathWithinRoot(root, join(root, "..cache", "a.txt"))).toBe(true);
    expect(await isRealPathWithinRoot(root, join(root, "..hidden"))).toBe(true);
  });

  it("rejects siblings, parents and symlinks pointing out", async () => {
    await symlink(outside, join(root, "link"));
    await symlink(join(outside, "secret.txt"), join(root, "file-link"));
    expect(await isRealPathWithinRoot(root, outside)).toBe(false);
    expect(await isRealPathWithinRoot(root, base)).toBe(false);
    expect(await isRealPathWithinRoot(root, join(root, "link"))).toBe(false);
    expect(await isRealPathWithinRoot(root, join(root, "link", "secret.txt"))).toBe(false);
    expect(await isRealPathWithinRoot(root, join(root, "file-link"))).toBe(false);
  });

  it("rejects a sibling that shares the root's name as a prefix", async () => {
    const sibling = join(base, "root-evil");
    await mkdir(sibling);
    expect(await isRealPathWithinRoot(root, sibling)).toBe(false);
  });

  it("rejects missing paths", async () => {
    expect(await isRealPathWithinRoot(root, join(root, "nope"))).toBe(false);
  });
});

describe("isEditTargetWithinRoot", () => {
  it("allows a new file in an existing directory, including a ..-prefixed one", async () => {
    await mkdir(join(root, "..cache"));
    expect(await isEditTargetWithinRoot(root, join(root, "new.txt"))).toBe(true);
    expect(await isEditTargetWithinRoot(root, join(root, "..cache", "new.txt"))).toBe(true);
  });

  it("refuses a missing parent, a symlinked-out parent and a dangling link", async () => {
    await symlink(outside, join(root, "link"));
    await symlink(join(outside, "later.txt"), join(root, "dangling"));
    expect(await isEditTargetWithinRoot(root, join(root, "a", "new.txt"))).toBe(false);
    expect(await isEditTargetWithinRoot(root, join(root, "link", "new.txt"))).toBe(false);
    expect(await isEditTargetWithinRoot(root, join(root, "dangling"))).toBe(false);
  });
});

describe("isCreatableWithinRoot", () => {
  it("allows nested directories that do not exist yet", async () => {
    expect(await isCreatableWithinRoot(root, join(root, "a", "b", "c.txt"))).toBe(true);
    expect(await isCreatableWithinRoot(root, join(root, "..a", "b", "c.txt"))).toBe(true);
  });

  it("refuses creation beneath a symlinked-out ancestor or dangling link", async () => {
    await symlink(outside, join(root, "link"));
    await symlink(join(outside, "later"), join(root, "dangling"));
    expect(await isCreatableWithinRoot(root, join(root, "link", "a", "b.txt"))).toBe(false);
    expect(await isCreatableWithinRoot(root, join(root, "dangling", "b.txt"))).toBe(false);
    expect(await isCreatableWithinRoot(root, join(outside, "a", "b.txt"))).toBe(false);
  });
});
