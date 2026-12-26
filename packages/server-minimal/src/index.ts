import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DaemonCapability, DaemonClient, LOCAL_USER_ID, hasDaemonBinaryOrThrow } from "@nodetool-ai/daemon-client";
import { createSqliteRepository } from "@nodetool-ai/database-sqlite";
import { createCoreExecutionHost } from "@nodetool-ai/nodes-core";
import { OpenAITextProvider, createLocalWorkspace, type TextProvider } from "@nodetool-ai/runtime-core";
import type { Repository } from "@nodetool-ai/models-core";
import { createDaemonRepository } from "@nodetool-ai/models-core/daemon-sqlite";
import { encrypt, decrypt } from "@nodetool-ai/security-core";
import { createServerCore } from "@nodetool-ai/server-core";
import { configureFeatures, type ConfiguredFeature, type FeatureDescriptor } from "@nodetool-ai/server-features";
import { ConfiguredTokenAuth } from "./auth.js";
import { OPTIONAL_FEATURE_CATALOG } from "./feature-catalog.js";

export { ConfiguredTokenAuth } from "./auth.js";

/** True only when at least one token is configured and every token maps to local owner `"1"` (R8). */
export function isSingleUserLocalTokens(tokens: Readonly<Record<string, string>>): boolean {
  const owners = Object.values(tokens);
  return owners.length > 0 && owners.every((owner) => owner === LOCAL_USER_ID);
}

export interface ResolveMinimalServerBackendInput {
  readonly tokens: Readonly<Record<string, string>>;
  readonly directory: string;
  readonly databasePath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly daemonPath?: string;
  readonly hasDaemonBinary?: boolean;
}

export interface MinimalServerBackendSelection {
  readonly directory: string;
  readonly databasePath: string;
  readonly useDaemon: boolean;
  readonly requiresMasterKey: boolean;
}

/**
 * Shared minimal-server backend and canonical database-path resolution used by
 * both `nodetool-server-minimal` and `nodetool serve` (R8, T10).
 *
 * Resolves one canonical SQLite file path before choosing daemon vs direct
 * SQLite so toggling `NODETOOL_DAEMON` never switches database files.
 */
export function resolveMinimalServerBackend(
  input: ResolveMinimalServerBackendInput
): MinimalServerBackendSelection {
  const env = input.env ?? process.env;
  const directory = resolve(input.directory);
  const databasePath = resolve(input.databasePath ?? join(directory, "nodetool.db"));
  const singleUser = isSingleUserLocalTokens(input.tokens);
  const daemonDisabled = env.NODETOOL_DAEMON === "0";
  const daemonEnabled = env.NODETOOL_DAEMON === "1";
  const binaryAvailable =
    singleUser && !daemonDisabled && !daemonEnabled
      ? (input.hasDaemonBinary ?? hasDaemonBinaryOrThrow(input.daemonPath, { env }))
      : false;
  const useDaemon = singleUser && !daemonDisabled && (daemonEnabled || binaryAvailable);
  return {
    directory,
    databasePath,
    useDaemon,
    requiresMasterKey: !useDaemon
  };
}

export interface MinimalAssetInfo {
  readonly id: string;
  readonly name: string;
  readonly content_type: string;
  readonly metadata: Record<string,unknown> | null;
  readonly uri: string;
}

export interface MinimalFeatureHost {
  readonly execution: ReturnType<typeof createCoreExecutionHost>;
  readonly readSecret: (userId: string, key: string) => Promise<string | undefined>;
  readonly readAsset: (userId: string, reference: unknown) => Promise<Uint8Array>;
  readonly getAssetInfo: (userId: string, reference: unknown) => Promise<MinimalAssetInfo>;
  readonly writeAsset: (userId: string, asset: {name:string;contentType:string;content:Uint8Array;metadata?:Record<string,unknown>|null}) => Promise<MinimalAssetInfo>;
}

export interface MinimalServerOptions {
  readonly directory: string;
  /** Canonical SQLite database file path shared by direct SQLite and daemon modes. Defaults to `<directory>/nodetool.db`. */
  readonly databasePath?: string;
  /** Transferred to this server: closed on startup failure and server shutdown. */
  readonly repository?: Repository;
  /**
   * Caller-owned daemon client for explicit single-user local mode (owner `"1"` only, R8).
   * Not closed by `createMinimalServer` on shutdown.
   */
  readonly daemonClient?: DaemonClient;
  /**
   * Connect to `nodetool-daemon` in explicit single-user local mode (owner `"1"` only, R8).
   * Refused when multi-user or non-local tokens are configured.
   */
  readonly useDaemon?: boolean;
  /** Optional explicit path to the `nodetool-daemon` executable used when `useDaemon` is true. */
  readonly daemonPath?: string;
  readonly masterKey?: string;
  readonly tokens: Readonly<Record<string, string>>;
  readonly provider?: TextProvider | ((userId: string) => TextProvider | Promise<TextProvider>);
  readonly openAIBaseURL?: string;
  readonly features?: readonly ConfiguredFeature<MinimalFeatureHost>[];
  readonly featureCatalog?: readonly FeatureDescriptor[];
}

function isDaemonNotFoundError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "not_found";
}

function wrapDaemonRepository(raw: Repository): Repository {
  return {
    list: (kind, userId) => raw.list(kind, userId),
    get: (kind, userId, id) => raw.get(kind, userId, id),
    async put(kind, userId, document) {
      const saved = await raw.put(kind, userId, document);
      if (kind === "secrets" && "value" in saved) {
        const { value: _secretValue, ...metadata } = saved;
        return {
          ...metadata,
          id: saved.id,
          user_id: saved.user_id,
          created_at: saved.created_at,
          updated_at: saved.updated_at
        };
      }
      return saved;
    },
    delete: (kind, userId, id) => raw.delete(kind, userId, id),
    close: () => raw.close()
  };
}

/** Compose SQLite or single-user local daemon, authenticated HTTP/MsgPack and explicitly installed features. */
export async function createMinimalServer(options: MinimalServerOptions): Promise<Awaited<ReturnType<typeof createServerCore>>> {
  let auth: ConfiguredTokenAuth;
  const directory = resolve(options.directory);
  const databasePath = resolve(options.databasePath ?? join(directory, "nodetool.db"));
  const daemonRequested = options.daemonClient !== undefined || options.useDaemon === true;
  const useDaemonRepo = daemonRequested && options.repository === undefined;
  let activeDaemonClient: DaemonClient | null = null;
  let ownsDaemonClient = false;
  try {
    auth = new ConfiguredTokenAuth(options.tokens);
    if (daemonRequested && !isSingleUserLocalTokens(options.tokens)) {
      throw new Error('Daemon mode is only allowed in single-user local mode where every token maps to user "1"');
    }
    if (!useDaemonRepo && (!options.masterKey || options.masterKey.length < 32)) {
      throw new Error("An explicit secrets master key of at least 32 characters is required");
    }
    await mkdir(directory, { recursive: true });
    await mkdir(dirname(databasePath), { recursive: true });
    if (useDaemonRepo) {
      if (options.daemonClient !== undefined) {
        activeDaemonClient = options.daemonClient;
        ownsDaemonClient = false;
      } else {
        const connectOptions: Parameters<typeof DaemonClient.connect>[0] = {
          database: databasePath,
          identity: { kind: "trusted", name: "nodetool-server-minimal" },
          want: [DaemonCapability.sql, DaemonCapability.secrets]
        };
        if (options.daemonPath) {
          connectOptions.daemonPath = options.daemonPath;
        }
        activeDaemonClient = await DaemonClient.connect(connectOptions);
        ownsDaemonClient = true;
      }
    }
  } catch (error) {
    await options.repository?.close();
    if (ownsDaemonClient && activeDaemonClient) {
      await activeDaemonClient.close();
    }
    throw error;
  }
  const repository =
    options.repository ??
    (activeDaemonClient !== null
      ? wrapDaemonRepository(
          createDaemonRepository(activeDaemonClient, {
            ownsClient: false,
            secretUserId: LOCAL_USER_ID
          })
        )
      : createSqliteRepository(databasePath));
  const closeOwnedResources = async (): Promise<void> => {
    try {
      await repository.close();
    } finally {
      if (ownsDaemonClient && activeDaemonClient) {
        await activeDaemonClient.close();
      }
    }
  };
  const masterKey = options.masterKey ?? "";
  try {
    const daemonForSecrets = activeDaemonClient;
    const readSecret = daemonForSecrets
      ? async (userId: string, key: string): Promise<string | undefined> => {
          if (userId !== LOCAL_USER_ID) {
            return undefined;
          }
          try {
            const reply = await daemonForSecrets.call("secrets.get", { name: key });
            const result = reply.result;
            return typeof result === "object" &&
              result !== null &&
              "value" in result &&
              typeof result.value === "string"
              ? result.value
              : undefined;
          } catch (error) {
            if (isDaemonNotFoundError(error)) {
              return undefined;
            }
            throw error;
          }
        }
      : async (userId: string, key: string): Promise<string | undefined> => {
          const secrets = await repository.list("secrets", userId);
          const secret = secrets.find((entry) => entry.key === key);
          return secret && typeof secret.encrypted_value === "string"
            ? decrypt(masterKey, userId, secret.encrypted_value)
            : undefined;
        };
    const execution = createCoreExecutionHost({
      workspace: async (userId, jobId) => {
        const userSegment = createHash("sha256").update(userId).digest("hex");
        const runSegment = createHash("sha256").update(jobId).digest("hex");
        const workspaceDirectory = join(directory, "workspaces", userSegment, runSegment);
        await mkdir(workspaceDirectory, { recursive: true });
        return createLocalWorkspace(workspaceDirectory);
      },
      provider: options.provider ?? (async (userId: string) => {
        const apiKey = await readSecret(userId, "OPENAI_API_KEY");
        if (!apiKey) {
          throw new Error("Configure OPENAI_API_KEY in the authenticated user's secrets");
        }
        return new OpenAITextProvider({
          apiKey,
          baseURL: options.openAIBaseURL
        });
      })
    });
    const getAssetInfo = async (userId: string, reference: unknown): Promise<MinimalAssetInfo> => {
      let id: unknown = reference;
      if (typeof reference === "object" && reference !== null) {
        id = "asset_id" in reference && typeof reference.asset_id === "string" && reference.asset_id.length > 0
          ? reference.asset_id
          : "uri" in reference ? reference.uri : undefined;
      }
      if (typeof id !== "string") {
        throw new Error("A persistent asset reference is required");
      }
      id = id.startsWith("asset://") ? id.slice(8) : id;
      if (typeof id !== "string") {
        throw new Error("Invalid asset reference");
      }
      const asset = await repository.get("assets", userId, id);
      if (!asset || typeof asset.id !== "string" || !/^[0-9a-f]{32}$/.test(asset.id)) {
        throw new Error("Asset not found");
      }
      const metadata = typeof asset.metadata === "object" && asset.metadata !== null && !Array.isArray(asset.metadata) ? Object.fromEntries(Object.entries(asset.metadata)) : null;
      return {id:asset.id,name:typeof asset.name === "string" ? asset.name : asset.id,content_type:typeof asset.content_type === "string" ? asset.content_type : "application/octet-stream",metadata,uri:`asset://${asset.id}`};
    };
    const readAsset = async (userId:string,reference:unknown):Promise<Uint8Array> => {
      const asset = await getAssetInfo(userId,reference);
      return new Uint8Array(await readFile(join(directory,"assets",asset.id)));
    };
    const writeAsset: MinimalFeatureHost["writeAsset"] = async (userId,asset) => {
      const id=randomBytes(16).toString("hex");
      const assetDirectory=join(directory,"assets");
      await mkdir(assetDirectory,{recursive:true});
      const file=join(assetDirectory,id);
      await writeFile(file,asset.content,{flag:"wx",mode:0o600});
      try {
        await repository.put("assets",userId,{id,name:asset.name,content_type:asset.contentType,size:asset.content.byteLength,metadata:asset.metadata ?? null});
      } catch(error) { await unlink(file); throw error; }
      return {id,name:asset.name,content_type:asset.contentType,metadata:asset.metadata ?? null,uri:`asset://${id}`};
    };
    const features = await configureFeatures(options.features ?? [], { execution, readAsset, readSecret, getAssetInfo, writeAsset }, options.featureCatalog ?? OPTIONAL_FEATURE_CATALOG);
    try {
      const app = await createServerCore({
        repository,
        auth,
        executor: {
          validate: (graph) => execution.validate(graph).map((issue) => {
            if (!issue.nodeType) {
              return issue;
            }
            try {
              features.requireNode(issue.nodeType);
              return issue;
            } catch (error) {
              if (error instanceof Error && "featureIds" in error) {
                return { ...issue, code: "code" in error && typeof error.code === "string" ? error.code : "FEATURE_NOT_INSTALLED", featureIds: error.featureIds, recovery: "recovery" in error ? error.recovery : undefined, message: error.message };
              }
              return issue;
            }
          }),
          run: (request) => execution.run({ ...request, emit: (event) => request.emit({ ...event }) })
        },
        assetDirectory: join(directory, "assets"),
        capabilities: ["workflows", "assets", "secrets", "execution", "remote-text", ...features.capabilities],
        secrets: useDaemonRepo
          ? {
              encrypt: (_userId, value) => value,
              decrypt: (_userId, value) => value
            }
          : {
              encrypt: (userId, value) => encrypt(masterKey, userId, value),
              decrypt: (userId, value) => decrypt(masterKey, userId, value)
            }
      });
      const originalClose = app.close.bind(app);
      let shutdownPromise: Promise<void> | null = null;
      const closeInOrder = (): Promise<void> => {
        if (shutdownPromise) {
          return shutdownPromise;
        }
        shutdownPromise = (async () => {
          let primaryError: unknown = null;
          let hasPrimaryError = false;
          try {
            // Drain Fastify listeners and server-core active jobs FIRST while
            // features, repository, and owned daemon client remain open.
            await originalClose();
          } catch (error) {
            primaryError = error;
            hasPrimaryError = true;
          }
          try {
            await features.close();
          } catch (error) {
            if (!hasPrimaryError) {
              primaryError = error;
              hasPrimaryError = true;
            }
          }
          try {
            await closeOwnedResources();
          } catch (error) {
            if (!hasPrimaryError) {
              primaryError = error;
              hasPrimaryError = true;
            }
          }
          if (hasPrimaryError) {
            throw primaryError;
          }
        })();
        return shutdownPromise;
      };
      function closeServer(): Promise<undefined>;
      function closeServer(cb: (err?: Error) => void): undefined;
      function closeServer(cb?: (err?: Error) => void): Promise<undefined> | undefined {
        if (typeof cb === "function") {
          void closeInOrder().then(
            () => cb(),
            (error: unknown) => cb(error instanceof Error ? error : new Error(String(error)))
          );
          return undefined;
        }
        return closeInOrder().then(() => undefined);
      }
      app.close = closeServer;
      return app;
    } catch (error) {
      await features.close();
      throw error;
    }
  } catch (error) {
    await closeOwnedResources();
    throw error;
  }
}

export { OPTIONAL_FEATURE_CATALOG } from "./feature-catalog.js";
