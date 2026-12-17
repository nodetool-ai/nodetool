#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createMinimalServer, resolveMinimalServerBackend, type MinimalFeatureHost } from "./index.js";
import type { ConfiguredFeature, ServerFeature } from "@nodetool-ai/server-features";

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

function parseConfiguredFeatures(raw: string | undefined): ConfiguredFeature<MinimalFeatureHost>[] {
  const configured: ConfiguredFeature<MinimalFeatureHost>[] = [];
  for (const entry of (raw ?? "").split(",").filter(Boolean)) {
    const separator = entry.indexOf("=");
    if (separator < 1) {
      throw new Error("NODETOOL_FEATURES entries must be feature-id=installed-package");
    }
    const id = entry.slice(0, separator);
    const specifier = entry.slice(separator + 1);
    if (!/^(@[a-z0-9-]+\/)?[a-z0-9-]+(\/[a-z0-9/.-]+)?$/.test(specifier)) {
      throw new Error("Features must name explicitly installed npm packages");
    }
    configured.push({
      id,
      load: async () => {
        const module: { default?: ServerFeature<MinimalFeatureHost> } = await import(specifier);
        if (!module.default) {
          throw new Error(`Configured feature ${id} has no default descriptor`);
        }
        return module.default;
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
  const backend = resolveMinimalServerBackend({
    directory: env.NODETOOL_DATA_DIR ?? "./nodetool-data",
    tokens,
    env
  });
  const app = await createMinimalServer({
    directory: backend.directory,
    databasePath: backend.databasePath,
    masterKey: env.SECRETS_MASTER_KEY ?? "",
    tokens,
    useDaemon: backend.useDaemon,
    features: configured,
    openAIBaseURL: env.OPENAI_BASE_URL
  });
  const removeSignalHandlers = (): void => {
    for (const signal of SHUTDOWN_SIGNALS) {
      process.removeListener(signal, onSignal);
    }
  };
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
    await app.listen({
      host: env.HOST ?? "127.0.0.1",
      port: Number(env.PORT ?? 7777)
    });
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
