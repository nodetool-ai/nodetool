#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createMinimalServer, resolveMinimalServerBackend, type MinimalFeatureHost } from "./index.js";
import type { ConfiguredFeature, FeatureDescriptor, ServerFeature } from "@nodetool-ai/server-features";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 7777;

function tokenAssignments(value: string | undefined): Record<string, string> {
  if (!value) {
    throw new Error("NODETOOL_TOKENS must be a JSON object mapping tokens to user IDs");
  }
  const parsed: unknown = JSON.parse(value);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("NODETOOL_TOKENS must be an object");
  }
  const tokens: Record<string, string> = {};
  for (const [key, owner] of Object.entries(parsed)) {
    if (typeof owner !== "string") {
      throw new Error("Every token assignment must name a user ID");
    }
    tokens[key] = owner;
  }
  return tokens;
}

export function parseListenHost(value: string | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : DEFAULT_HOST;
}

export function parseListenPort(value: string | undefined): number {
  const trimmed = value?.trim();
  if (!trimmed) {
    return DEFAULT_PORT;
  }
  const port = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be a whole number from 0 to 65535 (got "${value}")`);
  }
  return port;
}

function isValidFeaturePackageSpecifier(specifier: string): boolean {
  if (!/^(@[a-z0-9-]+\/)?[a-z0-9-]+(\/[a-z0-9.-]+)*$/.test(specifier)) {
    return false;
  }
  return !specifier.split("/").some((segment) => segment === "." || segment === "..");
}

function isOptionalStringArray(value: unknown): value is readonly string[] | undefined {
  return value === undefined || (Array.isArray(value) && value.every((item) => typeof item === "string"));
}

function isFeatureDescriptor(value: unknown): value is FeatureDescriptor {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  if (!("id" in value) || typeof value.id !== "string") {
    return false;
  }
  if (!("apiVersion" in value) || typeof value.apiVersion !== "number") {
    return false;
  }
  if ("packageName" in value && value.packageName !== undefined && typeof value.packageName !== "string") {
    return false;
  }
  if (
    "packId" in value &&
    value.packId !== undefined &&
    value.packId !== null &&
    typeof value.packId !== "string"
  ) {
    return false;
  }
  if ("requires" in value && !isOptionalStringArray(value.requires)) {
    return false;
  }
  if ("capabilities" in value && !isOptionalStringArray(value.capabilities)) {
    return false;
  }
  if ("nodeTypes" in value && !isOptionalStringArray(value.nodeTypes)) {
    return false;
  }
  return true;
}

export function isServerFeature(value: unknown): value is ServerFeature<MinimalFeatureHost> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  if (!("descriptor" in value) || !("activate" in value)) {
    return false;
  }
  return isFeatureDescriptor(value.descriptor) && typeof value.activate === "function";
}

export function parseConfiguredFeatures(raw: string | undefined): ConfiguredFeature<MinimalFeatureHost>[] {
  const configured: ConfiguredFeature<MinimalFeatureHost>[] = [];
  for (const entry of (raw ?? "").split(",").filter(Boolean)) {
    const separator = entry.indexOf("=");
    if (separator < 1) {
      throw new Error("NODETOOL_FEATURES entries must be feature-id=installed-package");
    }
    const id = entry.slice(0, separator);
    const specifier = entry.slice(separator + 1);
    if (!isValidFeaturePackageSpecifier(specifier)) {
      throw new Error("Features must name explicitly installed npm packages");
    }
    configured.push({
      id,
      load: async () => {
        const loaded: unknown = await import(specifier);
        const exported =
          typeof loaded === "object" && loaded !== null && "default" in loaded ? loaded.default : undefined;
        if (!isServerFeature(exported)) {
          throw new Error(`Configured feature ${id} must export a default server feature with descriptor and activate`);
        }
        return exported;
      }
    });
  }
  return configured;
}

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;

export async function startMinimalServerMain(
  env: NodeJS.ProcessEnv = process.env
): Promise<Awaited<ReturnType<typeof createMinimalServer>>> {
  const configured = parseConfiguredFeatures(env.NODETOOL_FEATURES);
  const tokens = tokenAssignments(env.NODETOOL_TOKENS);
  const host = parseListenHost(env.HOST);
  const port = parseListenPort(env.PORT);
  const daemonPath = env.NODETOOL_DAEMON_PATH?.trim() || undefined;
  const backend = resolveMinimalServerBackend({
    directory: env.NODETOOL_DATA_DIR ?? "./nodetool-data",
    tokens,
    env: daemonPath === env.NODETOOL_DAEMON_PATH ? env : { ...env, NODETOOL_DAEMON_PATH: daemonPath },
    daemonPath
  });
  const app = await createMinimalServer({
    directory: backend.directory,
    databasePath: backend.databasePath,
    masterKey: env.SECRETS_MASTER_KEY ?? "",
    tokens,
    useDaemon: backend.useDaemon,
    daemonPath,
    features: configured,
    openAIBaseURL: env.OPENAI_BASE_URL
  });
  const removeSignalHandlers = (): void => {
    for (const signal of SHUTDOWN_SIGNALS) {
      process.removeListener(signal, onSignal);
    }
  };
  const closeApp = app.close.bind(app);
  function closeServer(): Promise<undefined>;
  function closeServer(cb: (err?: Error) => void): undefined;
  function closeServer(cb?: (err?: Error) => void): Promise<undefined> | undefined {
    removeSignalHandlers();
    if (typeof cb === "function") {
      return closeApp(cb);
    }
    return closeApp();
  }
  app.close = closeServer;
  const onSignal = (): void => {
    removeSignalHandlers();
    void app.close().catch((error: unknown) => {
      app.log.error(error);
      process.exitCode = 1;
    });
  };
  for (const signal of SHUTDOWN_SIGNALS) {
    process.once(signal, onSignal);
  }
  try {
    await app.listen({ host, port });
  } catch (error) {
    removeSignalHandlers();
    await app.close().catch(() => undefined);
    throw error;
  }
  return app;
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === fileURLToPath(import.meta.url);
  }
}

if (isExecutedDirectly()) {
  await startMinimalServerMain();
}
