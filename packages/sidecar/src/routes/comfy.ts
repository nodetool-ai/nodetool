/**
 * ComfyUI target catalog, server status and graph import routes on the sidecar:
 * `comfy.nodes`, `comfy.serverStatus` and `comfy.importGraph`.
 *
 * Reads non-secret settings (`COMFY_TARGET`, `COMFY_SERVER_URL`,
 * `COMFY_WORKER_URL`) from the daemon's settings store and credentials
 * (`COMFY_API_KEY`, `COMFY_WORKER_TOKEN`) from the daemon's secret store,
 * falling back to the environment like the full server's `resolveSecret`.
 */
import { ClientErrorCode, DaemonError } from "@nodetool-ai/daemon-client";
import {
  comfyObjectInfoToMetadata,
  comfyOutputNames,
  comfyPromptToGraph,
  type ComfyApiPrompt,
  type ComfyObjectInfo
} from "@nodetool-ai/protocol";
import { WebsocketPythonBridge } from "@nodetool-ai/runtime/python-websocket-bridge";

import { KEYCHAIN_WAIT_MESSAGE } from "./models.js";
import { TrpcRouteError, type RouteContext, type TrpcRoute } from "./trpc.js";

export const COMFY_CLOUD_ORIGIN = "https://cloud.comfy.org";

const OBJECT_INFO_TTL_MS = 30 * 60 * 1000;
const SERVER_OBJECT_INFO_TTL_MS = 30 * 1000;

const COMFY_STATUS_FOLDERS = ["checkpoints", "diffusion_models", "loras"] as const;
type ComfyStatusFolder = (typeof COMFY_STATUS_FOLDERS)[number];

type ComfyTarget =
  | { kind: "cloud"; apiKey: string }
  | { kind: "server"; url: string }
  | { kind: "worker"; url: string; token?: string };

interface ComfyServerStatus {
  url: string;
  version: string | null;
  device: string | null;
  models: Record<ComfyStatusFolder, string[] | null>;
}

const objectInfoCache = new Map<string, { at: number; info: Promise<ComfyObjectInfo> }>();

/** Test hook: drop cached Comfy object_info responses. */
export function clearComfyCatalogCache(): void {
  objectInfoCache.clear();
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

function normalizeComfyServerUrl(value: string): string {
  const trimmed = stripTrailingSlashes(value.trim());
  return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function envValue(key: string): string {
  const raw = process.env[key];
  return typeof raw === "string" ? raw.trim() : "";
}

async function readSecret(context: RouteContext, key: string): Promise<string> {
  try {
    const stored = await context.secret(key);
    if (stored && stored.trim().length > 0) return stored.trim();
  } catch (error) {
    if (error instanceof DaemonError && error.code === ClientErrorCode.timeout) {
      throw new TrpcRouteError("SERVICE_UNAVAILABLE", KEYCHAIN_WAIT_MESSAGE);
    }
    throw error;
  }
  return envValue(key);
}

async function readSetting(context: RouteContext, key: string): Promise<string> {
  const stored = await context.store.getSetting?.({ userId: context.userId, key });
  if (stored && stored.trim().length > 0) return stored.trim();
  const fromSecret = await readSecret(context, key);
  if (fromSecret.length > 0) return fromSecret;
  return envValue(key);
}

async function resolveComfyTarget(context: RouteContext): Promise<ComfyTarget> {
  const [selected, serverUrl, apiKey] = await Promise.all([
    readSetting(context, "COMFY_TARGET"),
    readSetting(context, "COMFY_SERVER_URL"),
    readSecret(context, "COMFY_API_KEY")
  ]);

  switch (selected) {
    case "cloud":
      if (!apiKey) {
        throw new TrpcRouteError(
          "BAD_REQUEST",
          "The Comfy target is Comfy Cloud, but COMFY_API_KEY is not set. Add the key in Settings, or select another target."
        );
      }
      return { kind: "cloud", apiKey };
    case "server":
      if (!serverUrl) {
        throw new TrpcRouteError(
          "BAD_REQUEST",
          "The Comfy target is a ComfyUI server, but COMFY_SERVER_URL is not set. Set the URL, or select another target."
        );
      }
      return { kind: "server", url: normalizeComfyServerUrl(serverUrl) };
    case "worker": {
      const url = await readSetting(context, "COMFY_WORKER_URL");
      if (!url) {
        throw new TrpcRouteError(
          "BAD_REQUEST",
          "The Comfy target is a worker, but COMFY_WORKER_URL is not set. Select a running worker, or select another target."
        );
      }
      const token = await readSecret(context, "COMFY_WORKER_TOKEN");
      return { kind: "worker", url, token: token || undefined };
    }
    case "":
      break;
    default:
      throw new TrpcRouteError("BAD_REQUEST", `COMFY_TARGET is "${selected}". Use cloud, server or worker.`);
  }

  if (serverUrl) return { kind: "server", url: normalizeComfyServerUrl(serverUrl) };
  if (apiKey) return { kind: "cloud", apiKey };
  throw new TrpcRouteError(
    "BAD_REQUEST",
    "A Comfy workflow needs a place to run. Set COMFY_SERVER_URL for your own ComfyUI server, or add COMFY_API_KEY for Comfy Cloud, in Settings."
  );
}

function cachedObjectInfo(key: string, ttlMs: number, load: () => Promise<ComfyObjectInfo>): Promise<ComfyObjectInfo> {
  const cached = objectInfoCache.get(key);
  if (cached && Date.now() - cached.at < ttlMs) {
    return cached.info;
  }
  const info = load();
  objectInfoCache.set(key, { at: Date.now(), info });
  info.catch(() => {
    if (objectInfoCache.get(key)?.info === info) objectInfoCache.delete(key);
  });
  return info;
}

function fetchCloudObjectInfo(apiKey: string): Promise<ComfyObjectInfo> {
  return cachedObjectInfo(`cloud:${apiKey}`, OBJECT_INFO_TTL_MS, async () => {
    const res = await fetch(`${COMFY_CLOUD_ORIGIN}/api/object_info`, {
      headers: { "X-API-Key": apiKey, Accept: "application/json" }
    });
    if (!res.ok) {
      throw new Error(`Comfy Cloud node catalog request failed: HTTP ${res.status}`);
    }
    return (await res.json()) as ComfyObjectInfo;
  });
}

function fetchServerObjectInfo(serverUrl: string): Promise<ComfyObjectInfo> {
  const url = normalizeComfyServerUrl(serverUrl);
  return cachedObjectInfo(`server:${url}`, SERVER_OBJECT_INFO_TTL_MS, async () => {
    let res: Response;
    try {
      res = await fetch(`${url}/object_info`, { headers: { Accept: "application/json" } });
    } catch (error) {
      throw new Error(
        `Could not reach the ComfyUI server at ${url}. Start it or correct COMFY_SERVER_URL in Settings. (${messageOf(error)})`
      );
    }
    if (!res.ok) {
      const hint =
        res.status === 404 ? " ComfyUI may still be starting, or this URL may not be a ComfyUI server." : "";
      throw new Error(`The ComfyUI server at ${url} returned HTTP ${res.status} for its node catalog.${hint}`);
    }
    return (await res.json()) as ComfyObjectInfo;
  });
}

function fetchWorkerObjectInfo(url: string, token?: string): Promise<ComfyObjectInfo> {
  return cachedObjectInfo(`worker:${url}`, SERVER_OBJECT_INFO_TTL_MS, async () => {
    const bridge = new WebsocketPythonBridge({ wsUrl: url, workerToken: token, autoRestart: false });
    await bridge.connect();
    try {
      if (!bridge.supportsComfy()) {
        throw new Error(`The worker at ${url} does not front a ComfyUI server. Deploy the nodetool-worker-comfy image.`);
      }
      return (await bridge.comfyObjectInfo()) as ComfyObjectInfo;
    } finally {
      bridge.close();
    }
  });
}

function fetchTargetCatalog(target: ComfyTarget): Promise<ComfyObjectInfo> {
  switch (target.kind) {
    case "cloud":
      return fetchCloudObjectInfo(target.apiKey);
    case "server":
      return fetchServerObjectInfo(target.url);
    case "worker":
      return fetchWorkerObjectInfo(target.url, target.token);
  }
}

async function fetchServerStatus(serverUrl: string): Promise<ComfyServerStatus> {
  const url = normalizeComfyServerUrl(serverUrl);
  const get = (path: string): Promise<Response> => fetch(`${url}${path}`, { headers: { Accept: "application/json" } });

  let statsResponse: Response;
  try {
    statsResponse = await get("/system_stats");
  } catch (error) {
    throw new Error(`Nothing answered at ${url}. Start ComfyUI, or check the address and port. (${messageOf(error)})`);
  }
  if (!statsResponse.ok) {
    throw new Error(`${url} answered with HTTP ${statsResponse.status}. It may not be a ComfyUI server, or ComfyUI is still starting.`);
  }
  let stats: { system?: { comfyui_version?: unknown }; devices?: Array<{ name?: unknown }> };
  try {
    stats = (await statsResponse.json()) as typeof stats;
  } catch {
    throw new Error(`${url} answered, but not as a ComfyUI server.`);
  }

  const folders = await Promise.all(
    COMFY_STATUS_FOLDERS.map(async (folder) => {
      try {
        const res = await get(`/models/${folder}`);
        if (!res.ok) return null;
        const body: unknown = await res.json();
        return isStringArray(body) ? body : null;
      } catch {
        return null;
      }
    })
  );
  const models = Object.fromEntries(
    COMFY_STATUS_FOLDERS.map((folder, index) => [folder, folders[index]])
  ) as Record<ComfyStatusFolder, string[] | null>;

  const version = stats.system?.comfyui_version;
  const device = stats.devices?.[0]?.name;
  return {
    url,
    version: typeof version === "string" && version ? version : null,
    device: typeof device === "string" && device ? device : null,
    models
  };
}

const nodesRoute: TrpcRoute = {
  name: "comfy.nodes",
  kind: "query",
  async handle(_input, context) {
    const target = await resolveComfyTarget(context);
    try {
      const info = await fetchTargetCatalog(target);
      const requiredSettings = target.kind === "cloud" ? ["COMFY_API_KEY"] : [];
      return comfyObjectInfoToMetadata(info, { requiredSettings });
    } catch (error) {
      if (error instanceof TrpcRouteError) throw error;
      throw new TrpcRouteError("SERVICE_UNAVAILABLE", messageOf(error));
    }
  }
};

const serverStatusRoute: TrpcRoute = {
  name: "comfy.serverStatus",
  kind: "query",
  async handle(_input, context) {
    const serverUrl = await readSetting(context, "COMFY_SERVER_URL");
    if (!serverUrl) {
      throw new TrpcRouteError("BAD_REQUEST", "No ComfyUI address is saved.");
    }
    try {
      return await fetchServerStatus(serverUrl);
    } catch (error) {
      if (error instanceof TrpcRouteError) throw error;
      throw new TrpcRouteError("SERVICE_UNAVAILABLE", messageOf(error));
    }
  }
};

const importGraphRoute: TrpcRoute = {
  name: "comfy.importGraph",
  kind: "mutation",
  async handle(input, context) {
    let workflow = isObjectLike(input) ? input.workflow : undefined;
    if (typeof workflow === "string") {
      try {
        workflow = JSON.parse(workflow);
      } catch {
        workflow = null;
      }
    }
    if (!isObjectLike(workflow) || Array.isArray(workflow)) {
      throw new TrpcRouteError("BAD_REQUEST", "workflow must be a ComfyUI API-format object");
    }
    const prompt = workflow as ComfyApiPrompt;
    let outputNames: (cls: string) => string[] | undefined = () => undefined;
    try {
      const target = await resolveComfyTarget(context);
      const info = await fetchTargetCatalog(target);
      outputNames = (cls) => (info[cls] ? comfyOutputNames(info[cls]) : undefined);
    } catch {
      // Without the catalog, edges fall back to `output_<index>` handles.
    }
    return comfyPromptToGraph(prompt, outputNames);
  }
};

export const comfyRoutes: readonly TrpcRoute[] = [nodesRoute, serverStatusRoute, importGraphRoute];
