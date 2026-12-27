/**
 * Runtime management and built-in pack routes on the sidecar:
 * - `runtimes.list`, `runtimes.install`, `runtimes.remove`, `runtimes.job`, `runtimes.cancel`
 * - `packs.runtimeStatuses`, `packs.listBuiltins`, `packs.setBuiltinEnabled`
 *
 * Runtime operations delegate to `@nodetool-ai/runtime-install`, the same
 * shared installer used by the CLI (`nodetool runtime`) and desktop app.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import {
  BUILTIN_NODE_PACKS,
  resolveBuiltinPackEnabled
} from "@nodetool-ai/protocol";
import {
  RuntimeJobConflictError,
  RuntimeJobManager,
  UnknownRuntimeError,
  runtimeRegistryFor,
  type RuntimeRegistry
} from "@nodetool-ai/runtime-install";
import { createNodeRuntimeHost } from "@nodetool-ai/runtime-install/node-host";

import { TrpcRouteError, type TrpcRoute } from "./trpc.js";

interface PacksConfigFile {
  allow?: string[];
  allowUnlisted?: boolean;
  enabledBuiltins?: string[];
  disabledBuiltins?: string[];
}

interface BuiltinPackDto {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  required: boolean;
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;
}

function packsConfigPath(): string {
  return process.env["NODETOOL_PACKS_CONFIG"] ?? join(homedir(), ".config", "nodetool", "packs.json");
}

function readPacksConfigFile(path: string = packsConfigPath()): PacksConfigFile {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return {
      allow: stringArray(parsed["allow"]),
      allowUnlisted: typeof parsed["allowUnlisted"] === "boolean" ? parsed["allowUnlisted"] : undefined,
      enabledBuiltins: stringArray(parsed["enabledBuiltins"]),
      disabledBuiltins: stringArray(parsed["disabledBuiltins"])
    };
  } catch {
    return {};
  }
}

function readBuiltinPackOverrides(path: string = packsConfigPath()): Record<string, boolean> {
  const config = readPacksConfigFile(path);
  const overrides: Record<string, boolean> = {};
  for (const id of config.disabledBuiltins ?? []) overrides[id] = false;
  for (const id of config.enabledBuiltins ?? []) overrides[id] = true;
  return overrides;
}

function writeBuiltinPackOverrides(
  overrides: Record<string, boolean>,
  path: string = packsConfigPath()
): void {
  const current = readPacksConfigFile(path);
  const enabledBuiltins = Object.keys(overrides)
    .filter((id) => overrides[id])
    .sort();
  const disabledBuiltins = Object.keys(overrides)
    .filter((id) => !overrides[id])
    .sort();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify({ ...current, enabledBuiltins, disabledBuiltins }, null, 2)}\n`,
    "utf8"
  );
}

function builtinPackDtos(path: string = packsConfigPath()): BuiltinPackDto[] {
  const overrides = readBuiltinPackOverrides(path);
  return BUILTIN_NODE_PACKS.map((pack) => ({
    id: pack.id,
    name: pack.name,
    description: pack.description,
    required: pack.required ?? false,
    enabled: resolveBuiltinPackEnabled(pack, overrides[pack.id])
  }));
}

function parseIdsInput(input: unknown): { ids: string[]; reinstall: boolean } {
  if (!isObjectLike(input)) {
    throw new TrpcRouteError("BAD_REQUEST", "Expected an object with an ids array.");
  }
  const rawIds = input["ids"];
  if (!Array.isArray(rawIds) || rawIds.length === 0 || !rawIds.every((id) => typeof id === "string" && id.length > 0)) {
    throw new TrpcRouteError("BAD_REQUEST", "ids must be a non-empty array of runtime ids.");
  }
  const reinstall = input["reinstall"] === true;
  return { ids: rawIds, reinstall };
}

function parseJobIdInput(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  if (!isObjectLike(input)) {
    throw new TrpcRouteError("BAD_REQUEST", "Expected an object with an optional jobId.");
  }
  const jobId = input["jobId"];
  if (jobId === undefined || jobId === "") return undefined;
  if (typeof jobId !== "string") {
    throw new TrpcRouteError("BAD_REQUEST", "jobId must be a string.");
  }
  return jobId;
}

function mapRuntimeError(error: unknown): never {
  if (error instanceof TrpcRouteError) throw error;
  if (error instanceof UnknownRuntimeError) {
    throw new TrpcRouteError("BAD_REQUEST", error.message);
  }
  if (error instanceof RuntimeJobConflictError) {
    throw new TrpcRouteError("CONFLICT", error.message);
  }
  throw new TrpcRouteError("INTERNAL_SERVER_ERROR", error instanceof Error ? error.message : String(error));
}

function createDefaultRegistry(): RuntimeRegistry {
  return runtimeRegistryFor(createNodeRuntimeHost());
}

/** Build the runtime and pack routes against a `RuntimeJobManager` (injectable for tests). */
export function createRuntimeRoutes(
  manager: RuntimeJobManager = new RuntimeJobManager(createDefaultRegistry)
): readonly TrpcRoute[] {
  return [
    {
      name: "runtimes.list",
      kind: "query",
      async handle() {
        try {
          return await manager.list();
        } catch (error) {
          mapRuntimeError(error);
        }
      }
    },
    {
      name: "runtimes.install",
      kind: "mutation",
      async handle(input) {
        const { ids, reinstall } = parseIdsInput(input);
        try {
          return manager.startInstall(ids, { reinstall });
        } catch (error) {
          mapRuntimeError(error);
        }
      }
    },
    {
      name: "runtimes.remove",
      kind: "mutation",
      async handle(input) {
        const { ids } = parseIdsInput(input);
        try {
          return manager.startRemove(ids);
        } catch (error) {
          mapRuntimeError(error);
        }
      }
    },
    {
      name: "runtimes.job",
      kind: "query",
      async handle(input) {
        const jobId = parseJobIdInput(input);
        return manager.snapshot(jobId);
      }
    },
    {
      name: "runtimes.cancel",
      kind: "mutation",
      async handle(input) {
        const jobId = parseJobIdInput(input);
        return manager.cancel(jobId);
      }
    },
    {
      name: "packs.runtimeStatuses",
      kind: "query",
      async handle(input) {
        let filter: Set<string> | null = null;
        if (isObjectLike(input) && input["ids"] !== undefined) {
          const ids = stringArray(input["ids"]);
          if (!ids) {
            throw new TrpcRouteError("BAD_REQUEST", "ids must be an array of strings.");
          }
          filter = new Set(ids);
        }
        try {
          const { packages } = await manager.list();
          const statuses = packages
            .filter((row) => !filter || filter.has(row.id))
            .map((row) => ({ id: row.id, installed: row.installed }));
          return { statuses };
        } catch (error) {
          mapRuntimeError(error);
        }
      }
    },
    {
      name: "packs.listBuiltins",
      kind: "query",
      async handle() {
        return { packs: builtinPackDtos() };
      }
    },
    {
      name: "packs.setBuiltinEnabled",
      kind: "mutation",
      async handle(input) {
        if (!isObjectLike(input) || typeof input["id"] !== "string" || typeof input["enabled"] !== "boolean") {
          throw new TrpcRouteError("BAD_REQUEST", "Expected { id: string, enabled: boolean }.");
        }
        const id = input["id"];
        const enabled = input["enabled"];
        const pack = BUILTIN_NODE_PACKS.find((entry) => entry.id === id);
        if (!pack) {
          throw new TrpcRouteError("BAD_REQUEST", `Unknown built-in pack: ${id}`);
        }
        if (pack.required && !enabled) {
          throw new TrpcRouteError("BAD_REQUEST", `Built-in pack ${id} is required and cannot be disabled.`);
        }
        const overrides = readBuiltinPackOverrides();
        overrides[id] = enabled;
        writeBuiltinPackOverrides(overrides);
        return { packs: builtinPackDtos() };
      }
    }
  ];
}

export interface ManagedRuntimeRoutes {
  readonly routes: readonly TrpcRoute[];
  /** Cancel any running runtime install or remove job. */
  cancel(): void;
}

/** Build the runtime and pack routes along with a shutdown cancel handle. */
export function createManagedRuntimeRoutes(
  manager: RuntimeJobManager = new RuntimeJobManager(createDefaultRegistry)
): ManagedRuntimeRoutes {
  return {
    routes: createRuntimeRoutes(manager),
    cancel: (): void => {
      if (manager.snapshot().status === "running") {
        manager.cancel();
      }
    }
  };
}

export const runtimeRoutes: readonly TrpcRoute[] = createRuntimeRoutes();
