// The ProcessingContext node code receives in the native runner. Each member
// mirrors the one of the same name in packages/runtime/src/context.ts, with
// the host capabilities behind it:
//
//   workspace, workspaceDir      the `files` capability (HostOptions::workspaceDir)
//   storage                      in-memory temp store (memory:// URIs), as in a CLI run
//   assetStorage, createAsset    the `assets` capability (HostOptions::assetDir)
//   getSecret                    the `secrets` capability (HostOptions::secrets)
//   httpGet, downloadFile        the `http` capability (HostOptions::allowHttpFetch)
//
// Provider, tool and persistence interfaces are explicit per-run grants in
// ContextServices and models.mjs. No provider SDK or ambient database is opened.
import { fromJson } from "../values.mjs";
import { createGuestModels } from "./models.mjs";
import { ContextServices, hostSignal, contextCall } from "./context-services.mjs";
import { InMemoryStorageAdapter, hostAssetStorage } from "./storage.mjs";
import { LocalWorkspace, hostWorkspace } from "./workspace.mjs";
import * as fs from "./fs.mjs";
import { VariableChannel } from "guest-real:@nodetool-ai/runtime/variable-channel.js";
import { CostLedger } from "guest-real:@nodetool-ai/runtime-core/cost-ledger";
import { createContextHost } from "guest-real:@nodetool-ai/runtime-core/context-host";
import { HostError, isHostError, notGrantedError } from "guest-real:@nodetool-ai/runtime-core/host";
import { isSafePublicHttpsUrl } from "guest-real:@nodetool-ai/runtime-core/safe-url";
import { extForImageMime, sniffImageMime } from "guest-real:@nodetool-ai/runtime/providers/image-mime.js";
import { isPackageAssetUri, parsePackageAssetUri } from "@nodetool-ai/protocol";
import { fakeProviderResolver, fakeProvidersGranted } from "./fake-providers.mjs";
import { hostResponse } from "./fetch.mjs";
import { fetchExternalMedia } from "./media-fetch.mjs";

const NEVER_ABORTED = {
  aborted: false,
  reason: undefined,
  addEventListener() {},
  removeEventListener() {},
  throwIfAborted() {}
};

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === "string" && v.length > 0;

function randomHex(n) {
  let s = "";
  for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

function randomUUID() {
  const h = randomHex(32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20)}`;
}

function base64(bytes) {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text) {
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export class MemoryCache {
  constructor() {
    this._store = new Map();
  }
  async get(key) {
    const entry = this._store.get(key);
    if (!entry) return undefined;
    if (entry.expires !== null && Date.now() > entry.expires) {
      this._store.delete(key);
      return undefined;
    }
    return entry.value;
  }
  async set(key, value, ttlSeconds) {
    this._store.set(key, { value, expires: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null });
  }
  async has(key) {
    return (await this.get(key)) !== undefined;
  }
  async delete(key) {
    this._store.delete(key);
  }
}

const ASSET_EXT = {
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "video/mp4": "mp4",
  "text/plain": "txt",
  "application/json": "json",
  "model/gltf-binary": "glb"
};

export class GuestContext extends ContextServices {
  constructor({ jobId = "job", workflowId = null, signal, providerResolver = null, modelInterfaces = null, injectedTools = [], onMessage, userId, environment, modelOptions, modelServices } = {}) {
    super();
    this._providerResolver = providerResolver ?? (fakeProvidersGranted() ? fakeProviderResolver() : null);
    this._providers = new Map();
    this._providerPromises = new Map();
    this._modelInterfaces = modelInterfaces;
    const nativeTools=JSON.parse(globalThis.__host?.context?.tools?.()??'[]');
    if(!Array.isArray(nativeTools))throw new Error('Native tool definitions must be an array');
    this._injectedTools = [...injectedTools,...nativeTools.map(tool=>{
      if(typeof tool.name!=='string' || !tool.name || !globalThis.__host.context.has(`tool:${tool.name}`))throw new Error('Native tool definition has no callback grant');
      return {...tool,process:(_context,args)=>contextCall(this,`tool:${tool.name}`,{userId:this.userId,jobId:this.jobId,args})};
    })];
    this._sendControlEvent = null;
    this._messageListeners = new Set(onMessage ? [onMessage] : []);
    this._providerCost = null;
    this._costs = new CostLedger();
    this._messages = [];
    this._nodeStatuses = new Map();
    this._edgeStatuses = new Map();
    this.jobId = jobId;
    this.workflowId = workflowId;
    this.threadId = null;
    this.projectId = null;
    this.userId = userId ?? globalThis.__host?.context?.userId?.() ?? "default";
    this.signal = signal ?? hostSignal();
    this.triggerEvent = null;
    // Agent activity code reads it before falling back to the ambient scope.
    // The native runner opens no run trace scope of its own.
    this.runTraceContext = null;
    this.assetOutputMode = "native";
    this.persistOutputAssets = true;
    this.environment = { ...(environment ?? JSON.parse(globalThis.__host?.context?.environment?.() ?? "{}")) };
    this.authToken = null;
    const moduleResolution=fromJson(globalThis.__host?.context?.modules?.()??'null');
    this.sandboxModuleCatalog = moduleResolution ? {
      resolveForExecution(requirements) {
        const requested=new Set(requirements.map(entry=>entry.specifier));
        const modules=moduleResolution.modules.filter(module=>requested.has(module.specifier));
        const found=new Set(modules.map(module=>module.specifier));
        return {modules,statuses:[...requested].filter(specifier=>!found.has(specifier)).map(specifier=>({status:'error',packName:specifier,message:`Module '${specifier}' is not granted`}))};
      }
    } : null;
    this.cache = new MemoryCache();
    this.storage = new InMemoryStorageAdapter();
    this.assetStorage = hostAssetStorage();
    const grantedModels = modelOptions ?? JSON.parse(globalThis.__host?.context?.modelOptions?.() ?? "{}");
    this._models = modelServices ?? createGuestModels({ ...grantedModels, userId: this.userId, assetStorage: this.assetStorage });
    this._modelInterfaces = { ...this._models.interfaces, ...modelInterfaces };
    this.workspaceStorage = null;
    this.workspace = hostWorkspace();
    this.workspaceDir = this.workspace?.localDir ?? null;
    this._variables = {};
    this._channels = new Map();
    this._channelWriters = new Map();
    this._resolvedSecrets = new Set();
    this._normalizedOutputAssets = new WeakMap();
    this._host = null;
    this._hostScratchDir = null;
    this._hostScratchWorkspace = null;
    this.initializeNativePermissions();
  }

  get host() {
    if (!this._host) {
      this._host = createContextHost({
        backend: "native",
        getSignal: () => this.signal,
        getUserId: () => this.userId,
        getProjectId: () => this.projectId ?? "default",
        getProjectWorkspace: () => this.workspace,
        getScratchWorkspace: () => {
          if (this._hostScratchWorkspace) return this._hostScratchWorkspace;
          if (!this.workspace?.localDir) return null;
          const dir = `${this.workspace.localDir}/.scratch-${randomHex(8)}`;
          fs.mkdirSync(dir, { recursive: true });
          this._hostScratchDir = dir;
          this._hostScratchWorkspace = new LocalWorkspace(dir);
          return this._hostScratchWorkspace;
        },
        fetch: async (url, init) => {
          const callSignal = init?.signal;
          if (callSignal?.aborted || this.signal?.aborted) {
            throw new HostError("cancelled", "Host fetch cancelled (native)", "native");
          }
          if (!isSafePublicHttpsUrl(url)) {
            throw new HostError(
              "not_granted",
              `Refusing to fetch unsafe URL (must be https to a public host) on backend "native": ${url}`,
              "native"
            );
          }
          const hostCtx = globalThis.__host?.context;
          if (hostCtx?.has("http:request")) {
            const rawHeaders = init?.headers;
            const headers =
              rawHeaders && typeof rawHeaders.entries === "function"
                ? Object.fromEntries(rawHeaders.entries())
                : Array.isArray(rawHeaders)
                  ? Object.fromEntries(rawHeaders)
                  : rawHeaders ?? {};
            const req = {
              url: String(url),
              method: init?.method ?? "GET",
              headers,
              body: init?.body ?? null,
              redirect: init?.redirect ?? "follow",
              ...(init?.auth !== undefined ? { auth: init.auth } : {})
            };
            const result = await contextCall(this, "http:request", req);
            if (callSignal?.aborted || this.signal?.aborted) {
              throw new HostError("cancelled", "Host fetch cancelled (native)", "native");
            }
            return hostResponse(result, String(url));
          }
          if (init?.auth !== undefined) {
            throw notGrantedError(`io.fetch(auth:${init.auth})`, "native");
          }
          const method = (init?.method ?? "GET").toUpperCase();
          if (method !== "GET") {
            throw notGrantedError(`io.fetch(${method})`, "native");
          }
          try {
            const response = await fetchExternalMedia(url, init);
            if (callSignal?.aborted || this.signal?.aborted) {
              throw new HostError("cancelled", "Host fetch cancelled (native)", "native");
            }
            return response;
          } catch (err) {
            if (isHostError(err)) throw err;
            if (
              callSignal?.aborted ||
              this.signal?.aborted ||
              err?.name === "AbortError" ||
              (err instanceof Error && /was cancelled|aborted/i.test(err.message))
            ) {
              throw new HostError("cancelled", "Host fetch cancelled (native)", "native");
            }
            if (
              err instanceof Error &&
              /turned off in the native runner|http host capability is not installed|built without libcurl|Refusing to fetch unsafe URL/i.test(err.message)
            ) {
              throw new HostError(
                "not_granted",
                `${err.message} (backend "native")`,
                "native"
              );
            }
            throw err;
          }
        },
        exec: async () => {
          throw notGrantedError("io.exec", "native");
        },
        getSecret: async (key) => this.getSecret(key),
        getSetting: async (key) => this.getSetting(key),
        listSettings: async (keys) => {
          if (this.hasModelInterface("listSettings")) {
            return this._callModel("listSettings", { keys });
          }
          if (keys && keys.length > 0 && this.hasModelInterface("getSetting")) {
            const rows = [];
            for (const key of keys) {
              const value = await this.getSetting(key);
              if (value !== null) {
                rows.push({ key, value, description: "", updated_at: null });
              }
            }
            return rows;
          }
          throw notGrantedError("db.settings", "native");
        },
        getAsset: async (id) => {
          if (this.hasModelInterface("getAsset")) {
            return this._callModel("getAsset", { id });
          }
          if (this.hasModelInterface("getAssetInfo")) {
            const info = await this.getAssetInfo(id);
            if (!info) return null;
            return {
              id: info.id,
              name: info.name,
              content_type: info.content_type,
              metadata: info.metadata
            };
          }
          throw notGrantedError("db.assets", "native");
        },
        listAssets: async (query, cursor) => {
          if (this.hasModelInterface("listAssets")) {
            return this._callModel("listAssets", {
              projectId: this.projectId,
              query,
              cursor
            });
          }
          throw notGrantedError("db.assets", "native");
        },
        createAsset: async (bytes, meta) => {
          if (!this.hasModelInterface("createAsset")) {
            throw notGrantedError("storage.assets", "native");
          }
          return this.createAsset({
            name: meta.name,
            contentType: meta.contentType,
            content: bytes,
            parentId: meta.parentId ?? null,
            nodeId: meta.nodeId ?? null,
            metadata: meta.metadata ?? null,
            path: meta.path ?? null
          });
        },
        resolveAssetBytes: async (id) => {
          const { bytes } = await this.resolveAssetBytes(id);
          return bytes;
        },
        updateAssetBytes: async (id, bytes, meta) => {
          if (!this.hasModelInterface("updateAssetBytes")) {
            throw notGrantedError("storage.assets.update", "native");
          }
          const updated = await this.updateAssetBytes({
            assetId: id,
            content: bytes,
            ...(meta?.contentType !== undefined ? { contentType: meta.contentType } : {}),
            ...(meta?.name !== undefined ? { name: meta.name } : {})
          });
          if (!updated) return null;
          if (this.hasModelInterface("getAsset")) {
            const full = await this._callModel("getAsset", { id });
            if (full) return full;
          }
          return {
            id: updated.id,
            name: updated.name,
            content_type: updated.content_type,
            size: bytes.byteLength,
            metadata: updated.metadata
          };
        },
        getAssetUrl: async (id) => {
          let row = null;
          if (this.hasModelInterface("getAsset")) {
            row = await this._callModel("getAsset", { id });
          } else if (this.hasModelInterface("getAssetInfo")) {
            row = await this.getAssetInfo(id);
          } else {
            throw notGrantedError("storage.assets.url", "native");
          }
          if (!row) return null;
          const local = await this.localPath(row.id).catch(() => null);
          if (local) {
            const normalized = local.replace(/\\/g, "/");
            return normalized.startsWith("/") ? `file://${normalized}` : `file:///${normalized}`;
          }
          return `asset://${row.id}`;
        },
        putTempBytes: async (key, bytes, contentType) => {
          if (!this.storage) {
            throw notGrantedError("storage.temp", "native");
          }
          const normalized = key.startsWith("memory://") ? key.slice("memory://".length) : key;
          return this.storage.store(normalized, bytes, contentType);
        },
        readTempBytes: async (keyOrUri) => {
          if (!this.storage) {
            throw notGrantedError("storage.temp", "native");
          }
          const uri = keyOrUri.includes("://") ? keyOrUri : this.storage.uriForKey(keyOrUri);
          return this.storage.retrieve(uri);
        },
        deleteTempBytes: async (keyOrUri) => {
          if (!this.storage) {
            throw notGrantedError("storage.temp", "native");
          }
          const uri = keyOrUri.includes("://") ? keyOrUri : this.storage.uriForKey(keyOrUri);
          return this.storage.delete(uri);
        },
        cacheGet: async (key) => {
          const scopedKey = `host:${this.userId}:${key}`;
          const value = await this.cache.get(scopedKey);
          return value === undefined ? null : value;
        },
        cacheSet: async (key, value, ttlMs) => {
          const scopedKey = `host:${this.userId}:${key}`;
          const ttlSeconds = ttlMs !== undefined ? ttlMs / 1000 : undefined;
          await this.cache.set(scopedKey, value, ttlSeconds);
        },
        cacheDelete: async (key) => {
          const scopedKey = `host:${this.userId}:${key}`;
          const existed = await this.cache.has(scopedKey);
          if (existed) {
            await this.cache.delete(scopedKey);
          }
          return existed;
        },
        getStoryboard: async (id) => {
          if (!this.hasModelInterface("getStoryboard")) {
            throw notGrantedError("db.storyboards", "native");
          }
          return this.getStoryboard(id);
        },
        listStoryboards: async ({ limit }) => {
          if (!this.hasModelInterface("listStoryboards")) {
            throw notGrantedError("db.storyboards", "native");
          }
          return this.listStoryboards({
            ...(this.projectId ? { projectId: this.projectId } : {}),
            ...(limit !== undefined ? { limit } : {})
          });
        },
        findRecastStoryboard: async ({ templateId, recastKey }) => {
          if (!this.hasModelInterface("findRecastStoryboard")) {
            throw notGrantedError("db.storyboards", "native");
          }
          return this.findRecastStoryboard({
            ...(this.projectId ? { projectId: this.projectId } : {}),
            templateId,
            recastKey
          });
        },
        createStoryboard: async ({ id, name, document }) => {
          if (!this.hasModelInterface("createStoryboard")) {
            throw notGrantedError("db.storyboards", "native");
          }
          return this.createStoryboard({
            ...(id !== undefined ? { id } : {}),
            name,
            projectId: this.projectId ?? "default",
            document
          });
        },
        updateStoryboard: async (id, args) => {
          if (!this.hasModelInterface("updateStoryboard")) {
            throw notGrantedError("db.storyboards", "native");
          }
          return this.updateStoryboard(id, args);
        },
        deleteStoryboard: async (id) => {
          if (!this.hasModelInterface("deleteStoryboard")) {
            throw notGrantedError("db.storyboards", "native");
          }
          return this._callModel("deleteStoryboard", { id });
        },
        getScript: async (id) => {
          if (!this.hasModelInterface("getScript")) {
            throw notGrantedError("db.scripts", "native");
          }
          return this.getScript(id);
        },
        listScripts: async ({ timelineId, limit }) => {
          if (!this.hasModelInterface("listScripts")) {
            throw notGrantedError("db.scripts", "native");
          }
          return this._callModel("listScripts", {
            ...(this.projectId ? { projectId: this.projectId } : {}),
            ...(timelineId !== undefined ? { timelineId } : {}),
            ...(limit !== undefined ? { limit } : {})
          });
        },
        createScript: async ({ id, name, document }) => {
          if (!this.hasModelInterface("createScript")) {
            throw notGrantedError("db.scripts", "native");
          }
          return this.createScript({
            ...(id !== undefined ? { id } : {}),
            name,
            projectId: this.projectId ?? "default",
            document
          });
        },
        updateScript: async (id, args) => {
          if (!this.hasModelInterface("updateScript")) {
            throw notGrantedError("db.scripts", "native");
          }
          return this.updateScript(id, args);
        },
        deleteScript: async (id) => {
          if (!this.hasModelInterface("deleteScript")) {
            throw notGrantedError("db.scripts", "native");
          }
          return this._callModel("deleteScript", { id });
        },
        getTimelineSequence: async (id) => {
          if (!this.hasModelInterface("getTimelineSequence")) {
            throw notGrantedError("db.timelineSequences", "native");
          }
          return this.getTimelineSequence(id);
        },
        listTimelineSequences: async ({ limit }) => {
          if (!this.hasModelInterface("listTimelineSequences")) {
            throw notGrantedError("db.timelineSequences", "native");
          }
          return this._callModel("listTimelineSequences", {
            ...(this.projectId ? { projectId: this.projectId } : {}),
            ...(limit !== undefined ? { limit } : {})
          });
        },
        createTimelineSequence: async (sequence) => {
          if (!this.hasModelInterface("createTimelineSequence")) {
            throw notGrantedError("db.timelineSequences", "native");
          }
          return this.createTimelineSequence(sequence);
        },
        updateTimelineSequence: async (id, sequence, baseUpdatedAt) => {
          if (!this.hasModelInterface("updateTimelineSequence")) {
            throw notGrantedError("db.timelineSequences", "native");
          }
          return this._callModel("updateTimelineSequence", {
            id,
            sequence,
            ...(baseUpdatedAt !== undefined ? { baseUpdatedAt } : {})
          });
        },
        deleteTimelineSequence: async (id) => {
          if (!this.hasModelInterface("deleteTimelineSequence")) {
            throw notGrantedError("db.timelineSequences", "native");
          }
          return this._callModel("deleteTimelineSequence", { id });
        },
        getImageDocument: async (id) => {
          if (!this.hasModelInterface("getImageDocument")) {
            throw notGrantedError("db.imageDocuments", "native");
          }
          return this.getImageDocument(id);
        },
        listImageDocuments: async ({ limit }) => {
          if (!this.hasModelInterface("listImageDocuments")) {
            throw notGrantedError("db.imageDocuments", "native");
          }
          return this._callModel("listImageDocuments", {
            ...(this.projectId ? { projectId: this.projectId } : {}),
            ...(limit !== undefined ? { limit } : {})
          });
        },
        createImageDocument: async ({ id, name, width, height, backgroundColor, document }) => {
          if (!this.hasModelInterface("createImageDocument")) {
            throw notGrantedError("db.imageDocuments", "native");
          }
          return this.createImageDocument({
            ...(id !== undefined ? { id } : {}),
            name,
            projectId: this.projectId ?? "default",
            width,
            height,
            backgroundColor,
            document
          });
        },
        updateImageDocument: async (id, args) => {
          if (!this.hasModelInterface("updateImageDocument")) {
            throw notGrantedError("db.imageDocuments", "native");
          }
          return this._callModel("updateImageDocument", { id, ...args });
        },
        deleteImageDocument: async (id) => {
          if (!this.hasModelInterface("deleteImageDocument")) {
            throw notGrantedError("db.imageDocuments", "native");
          }
          return this._callModel("deleteImageDocument", { id });
        },
        getEntity: async (id) => {
          if (!this.hasModelInterface("getEntity")) {
            throw notGrantedError("db.entities", "native");
          }
          return this.getEntity(id);
        },
        listEntities: async (args) => {
          if (!this.hasModelInterface("listEntities")) {
            throw notGrantedError("db.entities", "native");
          }
          return this.listEntities({
            ...args,
            ...(this.projectId ? { projectId: this.projectId } : {})
          });
        },
        createEntity: async (args) => {
          if (!this.hasModelInterface("upsertEntity")) {
            throw notGrantedError("db.entities", "native");
          }
          const result = await this.upsertEntity({
            ...args,
            projectId: this.projectId ?? "default"
          });
          return result.entity;
        },
        updateEntity: async (id, args) => {
          if (!this.hasModelInterface("updateEntity")) {
            throw notGrantedError("db.entities", "native");
          }
          return this._callModel("updateEntity", {
            id,
            ...args,
            ...(this.projectId ? { projectId: this.projectId } : {})
          });
        },
        deleteEntity: async (id) => {
          if (!this.hasModelInterface("deleteEntity")) {
            throw notGrantedError("db.entities", "native");
          }
          return this._callModel("deleteEntity", { id });
        },
        getWorkflow: async (id) => {
          if (!this.hasModelInterface("getWorkflow")) {
            throw notGrantedError("db.workflows", "native");
          }
          return this._callModel("getWorkflow", { id });
        },
        listWorkflows: async (query, cursor) => {
          if (!this.hasModelInterface("listWorkflows")) {
            throw notGrantedError("db.workflows", "native");
          }
          return this._callModel("listWorkflows", {
            projectId: this.projectId,
            query,
            cursor
          });
        },
        createWorkflow: async (input) => {
          if (!this.hasModelInterface("createWorkflow")) {
            throw notGrantedError("db.workflows", "native");
          }
          return this._callModel("createWorkflow", {
            projectId: this.projectId ?? "default",
            input
          });
        },
        updateWorkflow: async (id, patch) => {
          if (!this.hasModelInterface("updateWorkflow")) {
            throw notGrantedError("db.workflows", "native");
          }
          return this._callModel("updateWorkflow", { id, patch });
        },
        deleteWorkflow: async (id) => {
          if (!this.hasModelInterface("deleteWorkflow")) {
            throw notGrantedError("db.workflows", "native");
          }
          return this._callModel("deleteWorkflow", { id });
        },
        getJob: async (id) => {
          if (!this.hasModelInterface("getHostJob")) {
            throw notGrantedError("db.jobs", "native");
          }
          return this._callModel("getHostJob", { id });
        },
        listJobs: async (query, cursor) => {
          if (!this.hasModelInterface("listJobs")) {
            throw notGrantedError("db.jobs", "native");
          }
          return this._callModel("listJobs", {
            projectId: this.projectId,
            query,
            cursor
          });
        },
        getThread: async (id) => {
          if (!this.hasModelInterface("getThread")) {
            throw notGrantedError("db.threads", "native");
          }
          return this._callModel("getThread", { id });
        },
        listThreads: async (query, cursor) => {
          if (!this.hasModelInterface("listThreads")) {
            throw notGrantedError("db.threads", "native");
          }
          return this._callModel("listThreads", {
            projectId: this.projectId,
            query,
            cursor
          });
        },
        createThread: async (input) => {
          if (!this.hasModelInterface("createThread")) {
            throw notGrantedError("db.threads", "native");
          }
          return this._callModel("createThread", {
            projectId: this.projectId ?? "default",
            input
          });
        },
        updateThread: async (id, patch) => {
          if (!this.hasModelInterface("updateThread")) {
            throw notGrantedError("db.threads", "native");
          }
          return this._callModel("updateThread", { id, patch });
        },
        deleteThread: async (id) => {
          if (!this.hasModelInterface("deleteThread")) {
            throw notGrantedError("db.threads", "native");
          }
          return this._callModel("deleteThread", { id });
        },
        getMessage: async (id) => {
          if (!this.hasModelInterface("getMessage")) {
            throw notGrantedError("db.messages", "native");
          }
          return this._callModel("getMessage", { id });
        },
        listMessages: async (query, cursor) => {
          if (!this.hasModelInterface("listMessages")) {
            throw notGrantedError("db.messages", "native");
          }
          return this._callModel("listMessages", { query, cursor });
        },
        createMessage: async (input) => {
          if (!this.hasModelInterface("createHostMessage")) {
            throw notGrantedError("db.messages", "native");
          }
          return this._callModel("createHostMessage", { input });
        },
        getProject: async (id) => {
          if (!this.hasModelInterface("getProject")) {
            throw notGrantedError("db.projects", "native");
          }
          return this._callModel("getProject", { id });
        },
        listProjects: async (query) => {
          if (!this.hasModelInterface("listProjects")) {
            throw notGrantedError("db.projects", "native");
          }
          return this._callModel("listProjects", { query });
        },
        createProject: async (input) => {
          if (!this.hasModelInterface("createProject")) {
            throw notGrantedError("db.projects", "native");
          }
          return this._callModel("createProject", { input });
        },
        updateProject: async (id, patch) => {
          if (!this.hasModelInterface("updateProject")) {
            throw notGrantedError("db.projects", "native");
          }
          return this._callModel("updateProject", { id, patch });
        },
        deleteProject: async (id) => {
          if (!this.hasModelInterface("deleteProject")) {
            throw notGrantedError("db.projects", "native");
          }
          return this._callModel("deleteProject", { id });
        }
      });
    }
    return this._host;
  }

  cleanupHostScratch() {
    const dir = this._hostScratchDir;
    this._hostScratchDir = null;
    this._hostScratchWorkspace = null;
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }

  // ------------------------------------------------------------- secrets

  get hasSecretResolver() {
    return true;
  }

  async getSecret(key) {
    const value = globalThis.__host?.secrets?.get(key) ?? null;
    if (value != null && value.length > 0) this._resolvedSecrets.add(value);
    return value;
  }

  getResolvedSecretValues() {
    return this._resolvedSecrets;
  }

  async getSecretRequired(key) {
    const value = await this.getSecret(key);
    if (value === null || value === "") throw new Error(`Missing required secret: ${key}`);
    return value;
  }

  // ----------------------------------------------------------- variables

  get(key, defaultValue) {
    return Object.prototype.hasOwnProperty.call(this._variables, key) ? this._variables[key] : defaultValue;
  }

  set(key, value) {
    this._variables[key] = value;
  }

  hasVariable(key) {
    return Object.prototype.hasOwnProperty.call(this._variables, key);
  }

  getVariables() {
    return { ...this._variables };
  }

  async storeStepResult(key, value) {
    this._variables[key] = value;
    return "";
  }

  async loadStepResult(key, defaultValue) {
    return this.get(key, defaultValue);
  }

  registerChannelWriters(name, count) {
    this._channelWriters.set(name, (this._channelWriters.get(name) ?? 0) + count);
  }

  getChannel(name) {
    let channel = this._channels.get(name);
    if (!channel) {
      channel = new VariableChannel();
      this._channels.set(name, channel);
      if ((this._channelWriters.get(name) ?? 0) === 0) channel.close();
    }
    return channel;
  }

  markChannelWriterDone(name) {
    const remaining = (this._channelWriters.get(name) ?? 0) - 1;
    this._channelWriters.set(name, Math.max(0, remaining));
    if (remaining <= 0) this.getChannel(name).close();
  }

  closeAllChannels() {
    for (const channel of this._channels.values()) channel.close();
  }

  hasChannelWriters(name) {
    return (this._channelWriters.get(name) ?? 0) > 0;
  }

  // -------------------------------------------------------------- assets

  /**
   * Without an asset directory this fails as the TypeScript context does
   * without a database. With one, the bytes land at `<id>.<ext>` there.
   */
  async createAsset(args) {
    return this._callModel("createAsset", {
      ...args, content: args.content ?? args.instructions,
      workflowId: this.workflowId, jobId: this.jobId, projectId: this.projectId
    });
  }

  async getAssetInfo(assetId) {
    return this.hasModelInterface("getAssetInfo") ? this._callModel("getAssetInfo", {assetId}) : null;
  }

  async localPath(uri) {
    return this._models.repository ? this._models.localPath(uri) : null;
  }

  _assetAdapters() {
    return [this.assetStorage, this.storage].filter((a, i, all) => a !== null && all.indexOf(a) === i);
  }

  _parseAssetIdCandidates(assetId) {
    const trimmed = assetId.trim();
    if (!trimmed) return [];
    let raw = trimmed;
    if (raw.startsWith("asset://")) raw = raw.slice("asset://".length);
    else if (raw.startsWith("/api/storage/")) raw = raw.slice("/api/storage/".length);
    else if (raw.startsWith("api/storage/")) raw = raw.slice("api/storage/".length);
    const primary = raw.split(/[?#]/)[0];
    if (!primary) return [];
    const slash = primary.lastIndexOf("/");
    const dir = slash >= 0 ? primary.slice(0, slash + 1) : "";
    const last = slash >= 0 ? primary.slice(slash + 1) : primary;
    return Array.from(new Set([primary, dir + last.replace(/\.[^.]+$/, "")].filter(Boolean)));
  }

  _assetKeysFor(candidate) {
    const keys = [candidate, `assets/${candidate}`];
    if (this.userId && !candidate.startsWith(`${this.userId}/`)) keys.unshift(`${this.userId}/${candidate}`);
    return keys;
  }

  /**
   * Asset bytes from the asset and temp stores, by the keys the TypeScript
   * context tries. `package://<pkg>/<path>` reads <pkg>/<path> from the
   * package assets directory (HostOptions::packageAssetsDir), and fails when
   * none is granted or the file is missing. The HTTP fallbacks to a NodeTool
   * server are not available.
   */
  async resolveAssetBytes(assetId) {
    const attempts = [];
    if (this._models.repository && !/^(memory:|data:|https?:|file:|package:)/.test(String(assetId).trim())) {
      return {bytes: await this._models.resolveAssetBytes(assetId), attempts};
    }
    const trimmed = String(assetId).trim();
    if (isPackageAssetUri(trimmed)) {
      const ref = parsePackageAssetUri(trimmed);
      if (!ref) throw new Error(`Invalid package asset URI: ${trimmed}`);
      const packageAssets = globalThis.__host.packageAssets;
      const packageKey = `${ref.packageName}/${ref.path}`;
      const bytes = packageAssets.bound?.() ? await packageAssets.readAsync(packageKey) : packageAssets.read(packageKey);
      if (!bytes) throw new Error(`Package asset not found: ${trimmed}`);
      attempts.push(`package asset: ${trimmed}`);
      return { bytes, attempts };
    }
    const adapters = this._assetAdapters();
    const tryUri = async (adapter, uri) => {
      try {
        const bytes = await adapter.retrieve(uri);
        if (bytes) return bytes;
        attempts.push(`storage miss: ${uri}`);
      } catch (error) {
        attempts.push(`storage error: ${uri} (${error instanceof Error ? error.message : String(error)})`);
      }
      return null;
    };
    if (trimmed.includes("://") && !trimmed.startsWith("asset://")) {
      for (const adapter of adapters) {
        const bytes = await tryUri(adapter, trimmed);
        if (bytes) return { bytes, attempts };
      }
    }
    const ids = this._parseAssetIdCandidates(trimmed);
    for (const adapter of adapters) {
      for (const candidate of ids) {
        for (const key of this._assetKeysFor(candidate)) {
          let uri;
          try {
            uri = adapter.uriForKey(key);
          } catch {
            continue;
          }
          const bytes = await tryUri(adapter, uri);
          if (bytes) return { bytes, attempts };
        }
      }
      const bareId = ids[ids.length - 1];
      if (!bareId) continue;
      const owner = this.userId;
      // An id without its extension names <dir>/<id>.<ext>. The host reads the
      // owner's folder (or the id's own folder) for it, instead of the listing
      // below walking and sorting the whole store.
      if (typeof adapter.findStem === "function") {
        const slash = bareId.lastIndexOf("/");
        const stem = bareId.slice(slash + 1);
        const dirs = slash >= 0 ? [bareId.slice(0, slash)] : owner ? [owner, ""] : [""];
        for (const dir of dirs) {
          for (const key of adapter.findStem(dir, stem)) {
            if (/_(thumb|proxy)\./.test(key.slice(key.lastIndexOf("/") + 1))) continue;
            const bytes = await tryUri(adapter, adapter.uriForKey(key));
            if (bytes) return { bytes, attempts };
          }
        }
      }
      const prefixes = owner && !bareId.startsWith(`${owner}/`) ? [`${owner}/${bareId}`, bareId, owner, ""] : [bareId, ""];
      for (const prefix of prefixes) {
        try {
          const { entries } = await adapter.list(prefix);
          const needle = `${bareId}.`;
          const match = entries.find((e) => {
            const name = e.key.slice(e.key.lastIndexOf("/") + 1);
            return (e.key.startsWith(needle) || name.startsWith(needle)) && !/_(thumb|proxy)\./.test(name);
          });
          if (match) {
            const bytes = await tryUri(adapter, match.uri);
            if (bytes) return { bytes, attempts };
          }
        } catch (error) {
          attempts.push(`storage list error (${error instanceof Error ? error.message : String(error)})`);
        }
      }
    }
    return { bytes: null, attempts };
  }

  async assetToSandbox(assetId,path) {
    if(!this.workspace)throw new Error('Workspace is unavailable for this run');
    const {bytes}=await this.resolveAssetBytes(assetId);
    if(!bytes)throw new Error(`Unable to resolve asset '${assetId}' to sandbox bytes`);
    await this.workspace.write(path,bytes);
    return this.resolveWorkspacePath(path);
  }

  async sandboxToAsset(path) {
    if(!this.workspace)throw new Error('Workspace is unavailable for this run');
    const content=await this.workspace.read(path);
    if(content===null)throw new Error(`File '${path}' does not exist`);
    const name=this.workspace.key(path).split('/').pop();
    const extension=name.split('.').pop().toLowerCase();
    const mime={txt:'text/plain',md:'text/markdown',json:'application/json',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',wav:'audio/wav',mp3:'audio/mpeg',mp4:'video/mp4',glb:'model/gltf-binary'}[extension]??'application/octet-stream';
    const asset=await this.createAsset({name,contentType:mime,content});
    return {type:mime.startsWith('image/')?'image':mime.startsWith('audio/')?'audio':mime.startsWith('video/')?'video':'document',uri:`asset://${asset.id}`,asset_id:asset.id};
  }

  // ---------------------------------------------------------------- http

  async httpGet(url) {
    const http = globalThis.__host.http;
    const r = http.bound?.() ? await http.getAsync(url) : http.get(url);
    const body = r.body;
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      url: r.url,
      headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? r.contentType : null) },
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      text: async () => new TextDecoder().decode(body),
      json: async () => JSON.parse(new TextDecoder().decode(body))
    };
  }

  async downloadFile(url) {
    const response = await this.httpGet(url);
    if (!response.ok) throw new Error(`HTTP ${response.status} downloading ${url}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  // -------------------------------------------------------------- output

  resolveWorkspacePath(path) {
    if (this.workspaceDir == null) {
      throw new Error(
        "No workspace is assigned. File operations require a user-defined workspace. Please configure a workspace before performing disk I/O operations."
      );
    }
    return `${this.workspaceDir}/${this.workspace.key(path)}`;
  }

  static _isAssetLike(value) {
    return isRecord(value) && "type" in value && ("uri" in value || "data" in value || "asset_id" in value);
  }

  static _decodeAssetData(data) {
    if (data === null || data === undefined) return null;
    if (data instanceof Uint8Array) return data;
    if (Array.isArray(data) && data.every((v) => Number.isInteger(v))) return new Uint8Array(data);
    if (typeof data === "string") return fromBase64(data);
    return null;
  }

  static _guessMime(asset, bytes) {
    const declared = asset.mimeType ?? asset.mime_type ?? asset.content_type;
    if (isNonEmptyString(declared) && declared !== "image/unknown") return declared;
    const type = String(asset.type ?? "").toLowerCase();
    if (type.includes("image")) return (bytes && sniffImageMime(bytes)) ?? "image/png";
    if (type.includes("audio")) return "audio/wav";
    if (type.includes("video")) return "video/mp4";
    if (type.includes("text")) return "text/plain";
    if (type.includes("model3d")) return "model/gltf-binary";
    return "application/octet-stream";
  }

  async _assetBytes(asset) {
    const decoded = GuestContext._decodeAssetData(asset.data);
    if (decoded) return decoded;
    const uri = asset.uri;
    if (typeof uri === "string" && this.storage) {
      const stored = await this.storage.retrieve(uri);
      if (stored) return stored;
    }
    if (typeof uri === "string" && (uri.startsWith("asset://") || /^\/?api\/storage\//.test(uri))) {
      const { bytes } = await this.resolveAssetBytes(uri);
      if (bytes) return bytes;
    }
    if (isNonEmptyString(asset.asset_id)) {
      const { bytes } = await this.resolveAssetBytes(`asset://${asset.asset_id}`);
      if (bytes) return bytes;
    }
    return null;
  }

  async _materializeAsset(raw, mode) {
    if (mode === "native" || mode === "raw") return raw;
    // Loaded on first use: the codec module pulls in the tracing helpers.
    const { encodeRawImageRef } = await import("guest-real:@nodetool-ai/runtime/image-codec.js");
    const asset = await encodeRawImageRef(raw);
    const bytes = await this._assetBytes(asset);
    if (!bytes) return asset;
    const mime = GuestContext._guessMime(asset, bytes);
    const ext = extForImageMime(mime) ?? ASSET_EXT[mime] ?? "bin";
    if (mode === "data_uri") return { ...asset, uri: `data:${mime};base64,${base64(bytes)}` };
    if (mode === "storage_url" || mode === "temp_url") {
      const prefix = mode === "storage_url" ? "assets" : "temp";
      return { ...asset, uri: await this.storage.store(`${prefix}/${randomUUID()}.${ext}`, bytes, mime), data: undefined };
    }
    if (mode === "workspace") {
      if (!this.workspace) throw new Error("workspace_dir is required for workspace asset output");
      const key = `assets/${randomUUID()}.${ext}`;
      await this.workspace.write(key, bytes);
      return { ...asset, uri: this.workspace.uri(key), data: undefined };
    }
    return asset;
  }

  /** As ProcessingContext.normalizeOutputValue: bytes become {type: "bytes", length}. */
  async normalizeOutputValue(value, mode = this.assetOutputMode) {
    if (value === null || value === undefined) return value;
    if (value instanceof Uint8Array) return { type: "bytes", length: value.length };
    if (value instanceof ArrayBuffer) return { type: "bytes", length: value.byteLength };
    if (Array.isArray(value)) return Promise.all(value.map((item) => this.normalizeOutputValue(item, mode)));
    if (GuestContext._isAssetLike(value)) {
      let byMode = this._normalizedOutputAssets.get(value);
      if (!byMode) {
        byMode = new Map();
        this._normalizedOutputAssets.set(value, byMode);
      }
      let normalized = byMode.get(mode);
      if (!normalized) {
        normalized = this._materializeAsset(value, mode);
        byMode.set(mode, normalized);
      }
      try {
        return await normalized;
      } catch (error) {
        if (byMode.get(mode) === normalized) byMode.delete(mode);
        throw error;
      }
    }
    if (isRecord(value)) {
      const entries = await Promise.all(
        Object.entries(value).map(async ([k, v]) => [k, await this.normalizeOutputValue(v, mode)])
      );
      return Object.fromEntries(entries);
    }
    return value;
  }

  async assetsToDataUri(value) {
    return this.normalizeOutputValue(value, "data_uri");
  }

  async assetsToStorageUrl(value) {
    return this.normalizeOutputValue(value, "storage_url");
  }

  async assetsToWorkspaceFiles(value) {
    return this.normalizeOutputValue(value, "workspace");
  }

  async uploadAssetsToTemp(value) {
    return this.normalizeOutputValue(value, "temp_url");
  }
}

/** A fresh context for one run. */
export function createContext(jobId, workflowId) {
  return new GuestContext({ jobId, workflowId });
}

function serviceError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const HOST_DB_COLLECTIONS = new Set([
  "assets",
  "workflows",
  "jobs",
  "threads",
  "messages",
  "storyboards",
  "scripts",
  "timelineSequences",
  "imageDocuments",
  "entities",
  "projects",
  "settings"
]);

function parseServicePayload(requestJson) {
  let req;
  try {
    req = requestJson ? JSON.parse(requestJson) : {};
  } catch (err) {
    throw serviceError(
      "invalid",
      `Invalid service request JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (req === null || req === undefined) return {};
  if (typeof req !== "object" || Array.isArray(req)) {
    throw serviceError("invalid", "Service request payload must be a JSON object");
  }
  return req;
}

/**
 * Dispatcher for `globalThis.__nodetool.callService` (`GraphRunner::call`),
 * serving `"host.db.<collection>.<op>"` against a lazy persistent GuestContext
 * backed by the runner's granted SQLite handle.
 */
export function createHostServiceDispatcher() {
  let serviceContext = null;
  const ensureContext = () => {
    if (!serviceContext) {
      serviceContext = new GuestContext({ jobId: "service", workflowId: null });
    }
    return serviceContext;
  };
  return async function callHostService(service, requestJson) {
    if (typeof service !== "string" || !service.startsWith("host.db.")) {
      throw serviceError("not_found", `Unknown service: ${String(service)}`);
    }
    const parts = service.slice("host.db.".length).split(".");
    if (parts.length !== 2) {
      throw serviceError("not_found", `Unknown service: ${service}`);
    }
    const [collectionName, op] = parts;
    if (!HOST_DB_COLLECTIONS.has(collectionName)) {
      throw serviceError("not_found", `Unknown service: ${service}`);
    }
    const ctx = ensureContext();
    const collection = ctx.host.db[collectionName];
    if (!collection || typeof collection[op] !== "function") {
      throw serviceError("not_found", `Unknown service: ${service}`);
    }
    const req = parseServicePayload(requestJson);
    const prevProjectId = ctx.projectId;
    const prevSignal = ctx.signal;
    ctx.signal = hostSignal();
    if (typeof req.projectId === "string" && req.projectId.length > 0) {
      ctx.projectId = req.projectId;
    }
    try {
      if (op === "get") {
        const id = collectionName === "settings" ? (req.id ?? req.key) : req.id;
        if (typeof id !== "string") {
          throw serviceError("invalid", "id must be a non-empty string");
        }
        return await collection.get(id);
      }
      if (op === "list") {
        const cursor = req.cursor ?? null;
        let query;
        if (req.query !== undefined) {
          query = req.query;
        } else {
          const { cursor: _c, projectId: _p, ...rest } = req;
          query = Object.keys(rest).length > 0 ? rest : undefined;
        }
        return await collection.list(query, cursor);
      }
      if (op === "create") {
        let input;
        if (req.input !== undefined) {
          input = req.input;
        } else {
          const { projectId: _p, ...rest } = req;
          input = rest;
        }
        return await collection.create(input);
      }
      if (op === "update") {
        const id = req.id;
        if (typeof id !== "string") {
          throw serviceError("invalid", "id must be a non-empty string");
        }
        let patch;
        if (req.patch !== undefined) {
          patch = req.patch;
        } else {
          const { id: _id, projectId: _p, ...rest } = req;
          patch = rest;
        }
        return await collection.update(id, patch);
      }
      if (op === "delete") {
        const id = req.id;
        if (typeof id !== "string") {
          throw serviceError("invalid", "id must be a non-empty string");
        }
        await collection.delete(id);
        return null;
      }
      throw serviceError("not_found", `Unknown service: ${service}`);
    } finally {
      ctx.projectId = prevProjectId;
      ctx.signal = prevSignal;
    }
  };
}

export { NEVER_ABORTED };
