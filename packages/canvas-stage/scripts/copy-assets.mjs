import { copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";

async function listMatching(root, predicate, dir = root, results = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return results;
    }
    throw error;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await listMatching(root, predicate, full, results);
    } else if (entry.isFile() && predicate(entry.name)) {
      results.push(relative(root, full));
    }
  }
  return results;
}

const srcFiles = new Set(await listMatching("src", (name) => extname(name) === ".css"));
const expectedDts = new Set();
for (const rel of srcFiles) {
  const target = join("dist", rel);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join("src", rel), target);
  const dtsRel = `${rel}.d.ts`;
  expectedDts.add(dtsRel);
  await writeFile(join("dist", dtsRel), "export {};\n", "utf8");
}

const distCss = await listMatching("dist", (name) => extname(name) === ".css");
for (const rel of distCss) {
  if (!srcFiles.has(rel)) {
    await rm(join("dist", rel), { force: true });
  }
}

const distCssDts = await listMatching("dist", (name) => name.endsWith(".css.d.ts"));
for (const rel of distCssDts) {
  if (!expectedDts.has(rel)) {
    await rm(join("dist", rel), { force: true });
  }
}
