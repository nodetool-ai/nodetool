/**
 * The persistence a local (no-server) run gets: assets and timeline sequences,
 * against the same database `setupDb()` opens.
 *
 * Installed process-wide by each command that runs a graph, so every context
 * built downstream answers the same way. Wiring it per-entrance is what let
 * `nodetool debug` and `nodetool workflows run` disagree: a workflow that
 * saved an image ran under one and threw "ProcessingContext model interface
 * 'createAsset' is not configured" under the other.
 *
 * Asset mutations route through `@nodetool-ai/asset-services/backend`
 * (`DaemonAssetBackend` when `setupLocalDb()` is connected to a capable
 * `nodetool-daemon`, else `WorkspaceAssetBackend`) wrapped in
 * `withAssetMediaHooks` so CLI-generated assets get the same `Generated/`
 * layout, provenance, duration probing, and thumbnails as the server.
 */

import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";
import { setDefaultModelInterfaces } from "@nodetool-ai/runtime";
import type { AssetBackend } from "@nodetool-ai/asset-services/backend";

const CLI_DAEMON_OWNER_ID = "1";

let cliWorkspaceBackend: AssetBackend | null = null;
const cliDaemonBackends = new WeakMap<object, AssetBackend | null>();

export async function localModelInterfaces(): Promise<ProcessingContextModelInterfaces> {
  const {
    createAssetModelInterface,
    updateAssetBytesModelInterface
  } = await import("@nodetool-ai/asset-services");
  const {
    AssetUnsupportedError,
    DaemonAssetBackend,
    WorkspaceAssetBackend,
    backendTextDocumentModelInterfaces,
    hasAssetBackendResolver,
    resolveAssetBackend,
    setAssetBackendResolver,
    withAssetMediaHooks
  } = await import("@nodetool-ai/asset-services/backend");
  const { getActiveDaemonClient } = await import(
    "@nodetool-ai/cli-local/local-db"
  );
  // `createAsset` saves a file into the run's project folder. Loading the
  // folder service installs the resolver asset services reach it through.
  await import("@nodetool-ai/execution/service");
  // The CLI reads assets through adapters it builds over the asset folder.
  // This lets them find an asset whose bytes are a file in a project folder.
  const { installAssetFolderLookup } = await import(
    "@nodetool-ai/asset-services/external-asset-lookup"
  );
  installAssetFolderLookup();

  if (!hasAssetBackendResolver()) {
    const getWorkspaceBackend = (): AssetBackend => {
      cliWorkspaceBackend ??= withAssetMediaHooks(new WorkspaceAssetBackend());
      return cliWorkspaceBackend;
    };
    setAssetBackendResolver((userId) => {
      if (userId === CLI_DAEMON_OWNER_ID) {
        const client = getActiveDaemonClient();
        if (client) {
          if (!cliDaemonBackends.has(client)) {
            try {
              cliDaemonBackends.set(
                client,
                withAssetMediaHooks(new DaemonAssetBackend(client))
              );
            } catch (error) {
              if (error instanceof AssetUnsupportedError) {
                // Q3: older daemon without assets.unified.v1 falls back as a whole.
                cliDaemonBackends.set(client, null);
              } else {
                throw error;
              }
            }
          }
          const daemonBackend = cliDaemonBackends.get(client);
          if (daemonBackend) {
            return daemonBackend;
          }
        }
      }
      return getWorkspaceBackend();
    });
  }

  // Storyboards, the entity library and the game templates, from the same
  // module the server installs — a harness run has to write the rows a server
  // run writes, or it proves nothing about the server.
  const { documentModelInterfaces } = await import(
    "@nodetool-ai/document-services"
  );
  return {
    createAsset: createAssetModelInterface,
    updateAssetBytes: updateAssetBytesModelInterface,
    ...backendTextDocumentModelInterfaces(resolveAssetBackend),
    ...documentModelInterfaces(),
    convertDocumentToMarkdown: async (args) => {
      const { convertDocumentBytesToMarkdown } = await import(
        "@nodetool-ai/agents/text-document-transfer"
      );
      return convertDocumentBytesToMarkdown(args);
    }
  };
}

let installed: Promise<void> | null = null;

/** Install them as this process's default, once. */
export function installLocalModelInterfaces(): Promise<void> {
  if (!installed) {
    installed = localModelInterfaces().then((interfaces) => {
      setDefaultModelInterfaces(interfaces);
    });
  }
  return installed;
}
