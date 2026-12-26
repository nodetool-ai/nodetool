import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readInstallTree } from "../../src/packs/install-tree.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createTreeFixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "install-tree-")));
  roots.push(base);
  const project = join(base, "project");
  const scopedPkg = join(project, "node_modules", "@nodetool-ai", "sample");
  const plainPkg = join(project, "node_modules", "plain-pkg");
  await mkdir(scopedPkg, { recursive: true });
  await mkdir(plainPkg, { recursive: true });
  await writeFile(join(scopedPkg, "package.json"), JSON.stringify({ name: "@nodetool-ai/sample", version: "1.0.0" }));
  await writeFile(join(plainPkg, "package.json"), JSON.stringify({ name: "plain-pkg", version: "2.0.0" }));
  await writeFile(join(project, "node_modules", ".package-lock.json"), JSON.stringify({
    packages: {
      "node_modules/@nodetool-ai/sample": { version: "1.0.0", integrity: "sha512-sample" },
      "node_modules/plain-pkg": { version: "2.0.0", integrity: "sha512-plain" }
    }
  }));
  return { base, project, scopedPkg, plainPkg };
}

it("accepts packages under a symlinked ancestor directory", async () => {
  const { base, project, scopedPkg, plainPkg } = await createTreeFixture();
  const link = join(base, "project-link");
  await symlink(project, link, "dir");

  const tree = await readInstallTree(link);
  expect(tree).toEqual([
    { path: "node_modules/@nodetool-ai/sample", name: "@nodetool-ai/sample", version: "1.0.0", integrity: "sha512-sample", realPath: scopedPkg },
    { path: "node_modules/plain-pkg", name: "plain-pkg", version: "2.0.0", integrity: "sha512-plain", realPath: plainPkg }
  ]);
});

it("ignores regular files and dotfiles inside @scope directories and non-directory @entries", async () => {
  const { project, scopedPkg, plainPkg } = await createTreeFixture();
  await writeFile(join(project, "node_modules", "@nodetool-ai", ".DS_Store"), "finder");
  await writeFile(join(project, "node_modules", "@nodetool-ai", "README.txt"), "note");
  await writeFile(join(project, "node_modules", "@stray-file"), "not-a-directory");

  const tree = await readInstallTree(project);
  expect(tree).toEqual([
    { path: "node_modules/@nodetool-ai/sample", name: "@nodetool-ai/sample", version: "1.0.0", integrity: "sha512-sample", realPath: scopedPkg },
    { path: "node_modules/plain-pkg", name: "plain-pkg", version: "2.0.0", integrity: "sha512-plain", realPath: plainPkg }
  ]);
});

it("still refuses symlinked packages and symlinked @scope directories", async () => {
  const { base, project } = await createTreeFixture();
  const outside = join(base, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "package.json"), JSON.stringify({ name: "@nodetool-ai/linked", version: "1.0.0" }));
  await symlink(outside, join(project, "node_modules", "@nodetool-ai", "linked"), "dir");

  await expect(readInstallTree(project)).rejects.toThrow(/Installer refuses linked package/);

  await rm(join(project, "node_modules", "@nodetool-ai", "linked"), { force: true });
  await symlink(outside, join(project, "node_modules", "@linked-scope"), "dir");

  await expect(readInstallTree(project)).rejects.toThrow(/Installer refuses linked package/);
});
