import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cliHostForPath, initializeCliRuntime } from "../src/runtime-env.js";

const directories: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("CLI runtime host", () => {
  it.each([
    ["/usr/local/lib/node_modules/@nodetool-ai/cli/dist/nodetool.js", "cli"],
    ["/home/test/project/node_modules/@nodetool-ai/cli/dist/nodetool.js", "cli"],
    ["/home/test/.npm/_npx/123/node_modules/@nodetool-ai/cli/dist/nodetool.js", "npx"],
    [String.raw`C:\Users\test\npm\_npx\123\node_modules\@nodetool-ai\cli\dist\nodetool.js`, "npx"],
    ["/checkout/packages/cli-game/src/nodetool.ts", "source"],
    ["/checkout/packages/cli-game/dist/nodetool.js", "source"]
  ])("recognizes %s", (path, host) => { expect(cliHostForPath(path)).toBe(host); });

  it.each([
    [{ version: "0.8.3" }, "0.8.3"],
    [{ version: 3 }, undefined],
    [{ name: "cli" }, undefined],
    [null, undefined]
  ])("reads only a string version from the CLI manifest: %j", (manifest, version) => {
    const directory = mkdtempSync(join(tmpdir(), "cli-runtime-env-"));
    directories.push(directory);
    const entry = join(directory, "dist", "nodetool.js");
    mkdirSync(join(directory, "dist"));
    writeFileSync(entry, "");
    writeFileSync(join(directory, "package.json"), JSON.stringify(manifest));
    vi.stubEnv("NODETOOL_HOST", "docker");
    vi.stubEnv("NODETOOL_CLI_VERSION", undefined);
    initializeCliRuntime(pathToFileURL(entry).href);
    expect(process.env["NODETOOL_CLI_VERSION"]).toBe(version);
  });

  it("reads package.json relative to the realpath of a symlinked entry", () => {
    const root = mkdtempSync(join(tmpdir(), "cli-runtime-env-symlink-"));
    directories.push(root);
    const pkgDir = join(root, "lib", "node_modules", "@nodetool-ai", "cli");
    const distDir = join(pkgDir, "dist");
    const binDir = join(root, "bin");
    mkdirSync(distDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    const realEntry = join(distDir, "nodetool.js");
    const symlinkEntry = join(binDir, "nodetool");
    writeFileSync(realEntry, "");
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ version: "1.2.3" }));
    symlinkSync(realEntry, symlinkEntry);
    vi.stubEnv("NODETOOL_HOST", undefined);
    vi.stubEnv("NODETOOL_CLI_VERSION", undefined);

    initializeCliRuntime(pathToFileURL(symlinkEntry).href);

    expect(process.env["NODETOOL_HOST"]).toBe("cli");
    expect(process.env["NODETOOL_CLI_VERSION"]).toBe("1.2.3");
  });
});
