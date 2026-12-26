import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { readCatalogIndex } from "@nodetool-ai/pack-core/catalog-data";

const workspaceRoot = resolve(import.meta.dirname, "../../..");

async function copyPackageDist(packageDir: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  await cp(join(packageDir, "package.json"), join(destination, "package.json"));
  await cp(join(packageDir, "dist"), join(destination, "dist"), { recursive: true });
}

it("preloads CLI pack resolution before serve static imports so singletons and refusePackInstallsInProcess are not split", async () => {
  const version = readCatalogIndex().coreVersion;
  const root = await mkdtemp(join(tmpdir(), "nodetool-cli-server-preload-"));
  try {
    const project = join(root, "local-app");
    const data = join(root, "data");
    const packsRoot = join(data, "nodetool", "packs", version);
    const generation = join(packsRoot, "g-0-0000000000000000");

    await mkdir(join(project, "node_modules", "@nodetool-ai", "cli"), { recursive: true });
    await mkdir(join(generation, "node_modules", "@nodetool-ai"), { recursive: true });

    // Local project owning the CLI install.
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "local-app", version: "1.0.0", dependencies: { "@nodetool-ai/cli": version } }));
    const cliRoot = join(project, "node_modules", "@nodetool-ai", "cli");
    await writeFile(join(cliRoot, "package.json"), JSON.stringify({ name: "@nodetool-ai/cli", version, type: "module", main: "./dist/index.js" }));
    await mkdir(join(cliRoot, "dist"), { recursive: true });
    await writeFile(join(cliRoot, "dist", "index.js"), "export {};\n");

    // CLI's own copies of host-shared core packages (separate physical directories from the pack project).
    await copyPackageDist(join(workspaceRoot, "packages/pack-manager"), join(project, "node_modules/@nodetool-ai/pack-manager"));
    await copyPackageDist(join(workspaceRoot, "packages/pack-core"), join(project, "node_modules/@nodetool-ai/pack-core"));
    await copyPackageDist(join(workspaceRoot, "packages/config"), join(project, "node_modules/@nodetool-ai/config"));
    await symlink(join(workspaceRoot, "packages/node-catalog/data"), join(project, "node_modules/@nodetool-ai/pack-core/data"), "junction").catch(() => undefined);
    await symlink(join(workspaceRoot, "packages/node-catalog"), join(project, "node_modules/@nodetool-ai/node-catalog"), "junction");
    await symlink(join(workspaceRoot, "packages/protocol"), join(project, "node_modules/@nodetool-ai/protocol"), "junction");
    await symlink(join(workspaceRoot, "packages/presets"), join(project, "node_modules/@nodetool-ai/presets"), "junction");
    await symlink(join(workspaceRoot, "node_modules/zod"), join(project, "node_modules/zod"), "junction");
    await symlink(join(workspaceRoot, "node_modules/commander"), join(project, "node_modules/commander"), "junction");
    await symlink(join(workspaceRoot, "node_modules/dotenv"), join(project, "node_modules/dotenv"), "junction");
    await symlink(join(workspaceRoot, "node_modules/js-yaml"), join(project, "node_modules/js-yaml"), "junction");

    // Pack project with its own separate copies of pack-manager, pack-core, config, cli-server, and stub websocket.
    await writeFile(join(packsRoot, "current.json"), JSON.stringify({ schemaVersion: 1, generation: "g-0-0000000000000000" }));
    await writeFile(join(generation, "package.json"), JSON.stringify({ name: "nodetool-packs", version: "1.0.0", private: true }));
    await copyPackageDist(join(workspaceRoot, "packages/cli-server"), join(generation, "node_modules/@nodetool-ai/cli-server"));
    await copyPackageDist(join(workspaceRoot, "packages/pack-manager"), join(generation, "node_modules/@nodetool-ai/pack-manager"));
    await copyPackageDist(join(workspaceRoot, "packages/pack-core"), join(generation, "node_modules/@nodetool-ai/pack-core"));
    await copyPackageDist(join(workspaceRoot, "packages/config"), join(generation, "node_modules/@nodetool-ai/config"));
    await copyPackageDist(join(workspaceRoot, "packages/cli-common"), join(generation, "node_modules/@nodetool-ai/cli-common"));
    await copyPackageDist(join(workspaceRoot, "packages/cli-execution"), join(generation, "node_modules/@nodetool-ai/cli-execution"));
    await symlink(join(workspaceRoot, "packages/pack-host"), join(generation, "node_modules/@nodetool-ai/pack-host"), "junction");
    await symlink(join(workspaceRoot, "packages/node-catalog"), join(generation, "node_modules/@nodetool-ai/node-catalog"), "junction");
    await symlink(join(workspaceRoot, "packages/node-sdk"), join(generation, "node_modules/@nodetool-ai/node-sdk"), "junction");
    await symlink(join(workspaceRoot, "packages/protocol"), join(generation, "node_modules/@nodetool-ai/protocol"), "junction");
    await symlink(join(workspaceRoot, "packages/presets"), join(generation, "node_modules/@nodetool-ai/presets"), "junction");
    await symlink(join(workspaceRoot, "node_modules/zod"), join(generation, "node_modules/zod"), "junction");
    await symlink(join(workspaceRoot, "node_modules/commander"), join(generation, "node_modules/commander"), "junction");
    await symlink(join(workspaceRoot, "node_modules/dotenv"), join(generation, "node_modules/dotenv"), "junction");
    await symlink(join(workspaceRoot, "node_modules/js-yaml"), join(generation, "node_modules/js-yaml"), "junction");

    // Stub @nodetool-ai/websocket inside the pack project to assert singleton identity and refusePackInstallsInProcess("serve").
    const wsDir = join(generation, "node_modules/@nodetool-ai/websocket");
    await mkdir(join(wsDir, "dist"), { recursive: true });
    await writeFile(
      join(wsDir, "package.json"),
      JSON.stringify({
        name: "@nodetool-ai/websocket",
        version,
        type: "module",
        exports: {
          "./pack-source": { import: "./dist/pack-source.js" },
          "./server": { import: "./dist/server.js" }
        }
      })
    );
    await writeFile(
      join(wsDir, "dist/pack-source.js"),
      "export function createCatalogPackSource() { return { registerProviders: async () => {} }; }\n"
    );
    await writeFile(
      join(wsDir, "dist/server.js"),
      `
        import { assertPackInstallProcessAllowed } from "@nodetool-ai/pack-manager/packs/install-process";
        import { loadCliPackSnapshot } from "@nodetool-ai/pack-manager/packs/host";
        export async function startServer() {
          let refused = false;
          try {
            assertPackInstallProcessAllowed();
          } catch (error) {
            refused = error instanceof Error && error.message.includes("serve");
          }
          let modeKind = null;
          try {
            const snapshot = await loadCliPackSnapshot();
            modeKind = snapshot.mode.kind;
          } catch {
            modeKind = null;
          }
          process.stdout.write(JSON.stringify({ refused, modeKind }));
        }
      `
    );

    const cliServerRoot = join(generation, "node_modules/@nodetool-ai/cli-server");
    const env = {
      ...process.env,
      XDG_DATA_HOME: data,
      APPDATA: data,
      NODETOOL_PACKS_CLI_ROOT: cliRoot
    };

    // Baseline control: without preload, serve.js static imports load the pack-project copy
    // of pack-manager before activatePackResolution, splitting both install-process and host singletons.
    const withoutPreload = spawnSync(
      process.execPath,
      [join(cliServerRoot, "dist/packs/serve.js")],
      { env, encoding: "utf8", timeout: 30000 }
    );
    expect(withoutPreload.status, `stderr: ${withoutPreload.stderr}\nstdout: ${withoutPreload.stdout}`).toBe(0);
    expect(JSON.parse(withoutPreload.stdout.trim())).toEqual({ refused: false, modeKind: null });

    // With cli-server's serve command, preload.js activates pack resolution before serve.js
    // evaluates its static imports, keeping pack-manager singletons and install refusal intact.
    const cliServerIndex = pathToFileURL(join(cliServerRoot, "dist/index.js")).href;
    const launcher = join(root, "run-serve.mjs");
    await writeFile(
      launcher,
      `import { run } from ${JSON.stringify(cliServerIndex)}; await run(["serve", "--host", "127.0.0.1", "--port", "0"]);`
    );

    const withPreload = spawnSync(process.execPath, [launcher], { env, encoding: "utf8", timeout: 30000 });
    expect(withPreload.status, `stderr: ${withPreload.stderr}\nstdout: ${withPreload.stdout}`).toBe(0);
    expect(JSON.parse(withPreload.stdout.trim())).toEqual({ refused: true, modeKind: "local" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
