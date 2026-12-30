import type {
  CoreHost,
  DocumentsPort,
  EditorNotification,
  JsScriptsPort,
  ScriptsPort,
  StoryboardsPort
} from "@nodetool-ai/document-client/ports";
import {
  jsScriptResponse,
  jsScriptUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import {
  scriptResponse,
  scriptUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/scripts.js";
import {
  storyboardResponse,
  storyboardUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import {
  createLiveClient,
  createTrpcDocumentBackend,
  type DocumentsLiveTrpcClient
} from "./documents.js";
import { createFeed } from "./feed.js";
import {
  createGenerationPort,
  createModelsPort,
  type GenerationConnection
} from "./generation.js";
import { createMediaPort } from "./media.js";
import { createTransport, type ServerConnection } from "./transport.js";

export {
  createTrpcDocumentBackend,
  type DocumentsLiveTrpcClient
} from "./documents.js";
export {
  extractTrpcLiveErrorMeta,
  mapTrpcLiveError,
  type TrpcErrorMapper
} from "./errors.js";
export type { GenerationConnection } from "./generation.js";

export interface ServerHostOptions
  extends ServerConnection, Partial<Omit<CoreHost, "documents">> {
  readonly liveClient?: DocumentsLiveTrpcClient;
  readonly subscribe?: DocumentsPort["subscribe"];
  readonly generationConnection?: GenerationConnection;
}

export interface ServerHost extends CoreHost {
  readonly jsScripts: JsScriptsPort;
  readonly scripts: ScriptsPort;
  readonly storyboards: StoryboardsPort;
  /** Observe notifications when no application NotifyPort was supplied. */
  onNotification(listener: (event: EditorNotification) => void): () => void;
  dispose(): void;
}

export function createServerHost(options: ServerHostOptions): ServerHost {
  const lifetime = new AbortController();
  const transport = createTransport(options, lifetime.signal);
  const live = options.liveClient ?? createLiveClient(transport);
  const listeners = new Set<(event: EditorNotification) => void>();
  const notify = (event: EditorNotification): void => {
    for (const listener of listeners) {
      listener(event);
    }
  };
  const notifications = options.notify ?? {
    notify,
    reportError: (error, context) =>
      notify({ severity: "error", message: `${context}: ${error.message}` })
  };
  return {
    userId: options.userId,
    projectId: options.projectId,
    readOnly: options.readOnly,
    documents: {
      ...createTrpcDocumentBackend(live),
      subscribe: createFeed(options.subscribe, lifetime.signal, notifications)
    },
    jsScripts: options.jsScripts ?? {
      get: (id) => transport.query("jsScripts.get", { id }, jsScriptResponse),
      create: (input) =>
        transport.mutate("jsScripts.create", input, jsScriptResponse),
      update: (input) =>
        transport.mutate("jsScripts.update", input, jsScriptUpdateOutput)
    },
    scripts: options.scripts ?? {
      get: (id) => transport.query("scripts.get", { id }, scriptResponse),
      create: (input) =>
        transport.mutate("scripts.create", input, scriptResponse),
      update: (input) =>
        transport.mutate("scripts.update", input, scriptUpdateOutput)
    },
    storyboards: options.storyboards ?? {
      get: (id) =>
        transport.query("storyboards.get", { id }, storyboardResponse),
      create: (input) =>
        transport.mutate("storyboards.create", input, storyboardResponse),
      update: (input) =>
        transport.mutate("storyboards.update", input, storyboardUpdateOutput)
    },
    media: options.media ?? createMediaPort(transport),
    notify: notifications,
    onNotification(listener) {
      lifetime.signal.throwIfAborted();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    navigation: options.navigation,
    preferences: options.preferences,
    generation:
      options.generation ??
      (options.generationConnection &&
        createGenerationPort(options.generationConnection, lifetime.signal)),
    models:
      options.models ??
      (options.generationConnection && createModelsPort(transport)),
    dispose() {
      lifetime.abort();
      listeners.clear();
    }
  };
}
