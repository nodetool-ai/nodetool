import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { detectInstallMode } from "@nodetool-ai/pack-manager/packs/mode";
import type { readInstalledPacks } from "@nodetool-ai/pack-manager/packs/installed";
import type { activatePackResolution, within } from "@nodetool-ai/pack-manager/packs/resolution";

interface ModeModule {
  readonly detectInstallMode: typeof detectInstallMode;
}

interface InstalledModule {
  readonly readInstalledPacks: typeof readInstalledPacks;
}

interface ResolutionModule {
  readonly activatePackResolution: typeof activatePackResolution;
  readonly within: typeof within;
}

/**
 * Activate CLI pack resolution before `serve` evaluates its static imports so
 * host-shared packages (such as `@nodetool-ai/pack-manager` and `@nodetool-ai/config`)
 * resolve once from the CLI instead of splitting between the pack project and CLI.
 */
async function activateInheritedPackResolution(): Promise<void> {
  const cliRoot = process.env["NODETOOL_PACKS_CLI_ROOT"];
  if (!cliRoot) {
    return;
  }
  const cliManifest = join(cliRoot, "package.json");
  if (!existsSync(cliManifest)) {
    return;
  }
  let packManagerEntry: string;
  try {
    packManagerEntry = createRequire(cliManifest).resolve("@nodetool-ai/pack-manager");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND") {
      return;
    }
    throw error;
  }
  const packManagerDir = dirname(packManagerEntry);
  const ext = packManagerEntry.endsWith(".ts") ? ".ts" : ".js";
  const serveUrl = new URL(import.meta.url.endsWith(".ts") ? "./serve.ts" : "./serve.js", import.meta.url);
  const modeLoaded: ModeModule = await import(pathToFileURL(join(packManagerDir, "packs", `mode${ext}`)).href);
  const resolutionLoaded: ResolutionModule = await import(pathToFileURL(join(packManagerDir, "packs", `resolution${ext}`)).href);
  let mode: ReturnType<typeof detectInstallMode>;
  try {
    mode = modeLoaded.detectInstallMode(cliManifest);
  } catch (error) {
    if (error instanceof Error && error.name === "CliRootNotFoundError") {
      return;
    }
    throw error;
  }
  if (mode.kind !== "global" && mode.kind !== "local") {
    return;
  }
  let packsRoot: string;
  try {
    packsRoot = realpathSync(mode.packsRoot);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  if (!resolutionLoaded.within(packsRoot, realpathSync(fileURLToPath(serveUrl)))) {
    return;
  }
  const installedLoaded: InstalledModule = await import(pathToFileURL(join(packManagerDir, "packs", `installed${ext}`)).href);
  const snapshot = installedLoaded.readInstalledPacks(mode);
  if (snapshot.resolution) {
    resolutionLoaded.activatePackResolution(snapshot.resolution);
  }
}

await activateInheritedPackResolution();
