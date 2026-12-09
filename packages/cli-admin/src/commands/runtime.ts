/**
 * `nodetool runtime list | add | remove | path` — install the heavy
 * third-party libraries and host tools the npm package leaves out into the
 * shared runtime directories managed by `@nodetool-ai/runtime-install`.
 */
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { Command } from "commander";
import {
  WAN2GP_VERSION,
  installWan2GP,
  runtimeLocations
} from "@nodetool-ai/config";
import {
  installRuntimeIds,
  listRuntimes,
  removeRuntimeIds
} from "@nodetool-ai/runtime-install";

import { optionalNodeRoot } from "@nodetool-ai/cli-common/optional-node-root";
import { asJson, printTable } from "@nodetool-ai/cli-common/commands/output";

import { cliRuntimeRegistry } from "./runtime-managed.js";
import { registerPythonPackCommands, type PythonPackOperations } from "./runtime-python-packs.js";

const WAN2GP_ID = "wan2gp";

function wan2gpDir(): string {
  const dir = runtimeLocations().wan2gp;
  if (!dir) {
    throw new Error("This host has no Wan2GP install directory. Set WAN2GP_MCP_URL to a Wan2GP server instead.");
  }
  return dir;
}

/** The first of `names` in the NodeTool conda environment, then on PATH. */
function findExecutable(names: readonly string[]): string | null {
  const windows = process.platform === "win32";
  const dirs: string[] = [];
  const conda = runtimeLocations().condaEnv;
  if (conda) {
    dirs.push(windows ? conda : join(conda, "bin"));
    if (windows) dirs.push(join(conda, "Library", "bin"), join(conda, "Scripts"));
  }
  dirs.push(...(process.env.PATH ?? "").split(delimiter).filter(Boolean));
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, windows ? `${name}.exe` : name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

async function addWan2GPWithOverrides(options: { python?: string; uv?: string; profile?: string }): Promise<void> {
  const python = options.python ?? findExecutable(["python3", "python"]);
  const uv = options.uv ?? findExecutable(["uv"]);
  if (!python || !uv) {
    throw new Error(
      "Installing Wan2GP needs a Python 3.10+ and uv (https://docs.astral.sh/uv/). Put them on PATH, or pass --python and --uv."
    );
  }
  const installDir = wan2gpDir();
  console.error(`Installing Wan2GP ${WAN2GP_VERSION} into ${installDir}`);
  await installWan2GP({
    installDir,
    platform: process.platform,
    python,
    uv,
    ...(options.profile && { profile: options.profile }),
    onEvent: (event) => {
      if (event.type === "stage") {
        console.error(event.label);
      }
    }
  });
}

export function registerRuntimeCommands(
  program: Command,
  options: { pythonPacks?: PythonPackOperations } = {}
): void {
  const runtime = program
    .command("runtime")
    .description(
      "Install runtime libraries by id. Node packs use `nodetool packs add`."
    );

  runtime
    .command("list")
    .description("List optional runtime packages and whether each is installed")
    .option("--json", "Print JSON")
    .action(async (options: { json?: boolean }) => {
      const rows = await listRuntimes(cliRuntimeRegistry());
      if (options.json) {
        asJson({ root: optionalNodeRoot(), condaEnv: runtimeLocations().condaEnv, packages: rows });
        return;
      }
      printTable(
        rows.map((row) => ({ ...row, installed: row.installed ? "yes" : "no" })),
        ["id", "name", "installed", "version", "description"]
      );
    });

  runtime
    .command("add")
    .description("Install one or more runtime packages by id")
    .argument("<ids...>", "Runtime package ids, from `nodetool runtime list`")
    .option("--python <path>", "wan2gp: the Python 3.10+ that runs Wan2GP's installer")
    .option("--uv <path>", "wan2gp: the uv executable Wan2GP's installer uses")
    .option("--profile <name>", "wan2gp: a Wan2GP hardware profile, such as RTX_40, instead of the detected one")
    .option("--reinstall", "python, yt-dlp, rust, blender, chrome: install again when already installed")
    .action(async (ids: string[], options: { python?: string; uv?: string; profile?: string; reinstall?: boolean }) => {
      const hasWan2gpOverride = Boolean(options.python || options.uv || options.profile);
      const standardIds = hasWan2gpOverride ? ids.filter((id) => id !== WAN2GP_ID) : ids;
      if (standardIds.length > 0) {
        await installRuntimeIds(cliRuntimeRegistry(), standardIds, {
          reinstall: options.reinstall === true,
          onProgress: (line) => console.error(line)
        });
      }
      if (hasWan2gpOverride && ids.includes(WAN2GP_ID)) {
        await addWan2GPWithOverrides(options);
      }
    });

  runtime
    .command("remove")
    .description("Uninstall one or more runtime packages by id")
    .argument("<ids...>", "Runtime package ids")
    .action(async (ids: string[]) => {
      await removeRuntimeIds(cliRuntimeRegistry(), ids, {
        onProgress: (line) => console.error(line)
      });
    });

  registerPythonPackCommands(runtime, options.pythonPacks);

  runtime
    .command("path")
    .description("Print the directory runtime packages install into")
    .action(() => {
      console.log(optionalNodeRoot());
    });
}
