import type { Chunk } from "@nodetool-ai/protocol";
import {
  getHfHubCacheDir as getConfigHfHubCacheDir,
  getLlamaCppCacheDir,
  importOptionalModule,
  importNodeBuiltin
} from "@nodetool-ai/config";
import { BaseProvider, type ProviderCapability } from "./base-provider.js";
import { ggufFileIsLanguageModel } from "./gguf-header.js";
import { resolveHubFile } from "./hf-hub-file.js";
import { cachedFileProbe, findModelFiles, modelFolders } from "./model-folders.js";
import {
  listedChatGgufs,
  RECOMMENDED_EMBEDDING_GGUFS,
  parseHfModelId,
  recommendedGgufAdapter,
  recommendedGgufId,
  type RecommendedGguf
} from "./node-llama-cpp-models.js";
import type {
  EmbeddingModel,
  LanguageModel,
  Message,
  MessageContent,
  ProviderStreamItem,
  ProviderTool,
  ToolCall
} from "./types.js";
import { missingRuntimePackageError, isString } from "@nodetool-ai/protocol";

/**
 * Minimal typed surface of the optional `node-llama-cpp` native binding. The
 * package ships its own full types, but it is an optional dependency that may
 * not be installed (cloud deploys, web-only dev), so we describe only the slice
 * we call here and load it lazily via {@link importOptionalModule}. Keeping the
 * contract local means this file type-checks whether or not the native package
 * is present.
 */
interface NodeLlamaModule {
  getLlama(options?: NodeLlamaOptions): Promise<NodeLlama>;
}

interface NodeLlamaOptions {
  /** GPU backend; `false` forces CPU, `"auto"` lets the binding detect. */
  gpu?: "auto" | "metal" | "cuda" | "vulkan" | false;
}

interface NodeLlama {
  loadModel(options: { modelPath: string }): Promise<NodeLlamaModel>;
}

interface NodeLlamaModel {
  createContext(options?: {
    contextSize?: number;
  }): Promise<NodeLlamaContext>;
  createEmbeddingContext(options?: {
    contextSize?: number;
  }): Promise<NodeLlamaEmbeddingContext>;
  dispose(): Promise<void>;
}

interface NodeLlamaContext {
  getSequence(): NodeLlamaContextSequence;
  dispose(): Promise<void>;
}

// The sequence is an opaque handle passed back to the chat session.
type NodeLlamaContextSequence = object;

interface NodeLlamaEmbedding {
  vector: readonly number[];
}

interface NodeLlamaEmbeddingContext {
  getEmbeddingFor(text: string): Promise<NodeLlamaEmbedding>;
  dispose(): Promise<void>;
}

/** A resolved function call in the chat history: the arguments the model
 * produced plus the result it was handed back. Replaying prior tool rounds as
 * these (rather than as prose) keeps the model's own function-calling syntax
 * in the transcript, which is what its template was trained on. */
interface ChatModelFunctionCall {
  type: "functionCall";
  name: string;
  description?: string;
  params: unknown;
  result: unknown;
  startsNewChunk?: boolean;
}

type ChatHistoryItem =
  | { type: "system"; text: string }
  | { type: "user"; text: string }
  | { type: "model"; response: (string | ChatModelFunctionCall)[] };

interface ChatSessionOptions {
  contextSequence: NodeLlamaContextSequence;
  systemPrompt?: string;
}

/** A single function exposed to the model, in node-llama-cpp's own shape:
 * a JSON-schema `params` describing the arguments, and a `handler` the
 * library invokes with the parsed (and grammar-validated) arguments once the
 * model finishes generating a call. `defineChatSessionFunction` is an
 * identity helper on the library side that exists purely to infer `params` ↔
 * `handler` argument types together; we don't rely on that inference here. */
interface ChatSessionModelFunction {
  description?: string;
  params?: Record<string, unknown>;
  /** Always answers with text: either the harness's tool result or `""`. */
  handler: (params: Record<string, unknown>) => Promise<string> | string;
}

type ChatSessionModelFunctions = Record<string, ChatSessionModelFunction>;

type DefineChatSessionFunction = (
  definition: ChatSessionModelFunction
) => ChatSessionModelFunction;

interface PromptOptions {
  onTextChunk?: (chunk: string) => void;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  signal?: AbortSignal;
  /** Ends generation without throwing once `signal` fires, keeping whatever
   * text was produced so far — used to stop right after a function call is
   * captured when there is no {@link onToolCall} to resolve it. */
  stopOnAbortSignal?: boolean;
  /** Native, grammar-constrained function calling: the model can only emit a
   * call matching one of these schemas, so no text-based parsing is needed. */
  functions?: ChatSessionModelFunctions;
}

interface NodeLlamaChatSession {
  setChatHistory(history: ChatHistoryItem[]): void;
  prompt(text: string, options?: PromptOptions): Promise<string>;
}

interface ChatSessionCtor {
  new (options: ChatSessionOptions): NodeLlamaChatSession;
}

/** Process-wide counter for tool-call ids. */
let toolCallSeq = 0;

/** Output cap when the caller sets none. Matches Ollama's default. */
const DEFAULT_MAX_TOKENS = 8192;

let _modulePromise: Promise<{
  getLlama: NodeLlamaModule["getLlama"];
  LlamaChatSession: ChatSessionCtor;
  defineChatSessionFunction: DefineChatSessionFunction;
}> | null = null;

async function loadNodeLlamaCpp(): Promise<{
  getLlama: NodeLlamaModule["getLlama"];
  LlamaChatSession: ChatSessionCtor;
  defineChatSessionFunction: DefineChatSessionFunction;
}> {
  if (!_modulePromise) {
    _modulePromise = (async () => {
      try {
        const mod = await importOptionalModule<{
          getLlama: NodeLlamaModule["getLlama"];
          LlamaChatSession: ChatSessionCtor;
          defineChatSessionFunction: DefineChatSessionFunction;
        }>("node-llama-cpp");
        return {
          getLlama: mod.getLlama,
          LlamaChatSession: mod.LlamaChatSession,
          defineChatSessionFunction: mod.defineChatSessionFunction
        };
      } catch (err) {
        _modulePromise = null;
        throw missingRuntimePackageError("node-llama-cpp", "node-llama-cpp", err);
      }
    })();
  }
  return _modulePromise;
}

type GpuBackend = "auto" | "metal" | "cuda" | "vulkan" | "cpu";

/**
 * Process-wide llama runtimes (one per GPU backend) and loaded models (one per
 * backend and model path). Provider instances are rebuilt freely (per
 * ProcessingContext, per configured-providers refresh), so a per-instance
 * cache reloaded a multi-GB GGUF on every run and left the old handle alive.
 * Promises are cached, not results, so concurrent first uses share one load.
 */
const _llamas = new Map<string, Promise<NodeLlama>>();
const _models = new Map<string, Promise<NodeLlamaModel>>();

function cacheOnce<T>(
  cache: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<T>
): Promise<T> {
  const cached = cache.get(key);
  if (cached) return cached;
  const pending = load();
  cache.set(key, pending);
  // A failed load must not poison the cache for the next attempt.
  pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

/**
 * Dispose every model loaded by any {@link NodeLlamaCppProvider} and drop the
 * cache. Call on shutdown; the next generation reloads what it needs.
 */
export async function disposeNodeLlamaCppModels(): Promise<void> {
  const pending = [..._models.values()];
  _models.clear();
  await Promise.all(
    pending.map(async (p) => {
      try {
        await (await p).dispose();
      } catch {
        // A load that failed or a model already disposed has nothing to free.
      }
    })
  );
}

/** Default directory for downloaded GGUF models: llama.cpp's own cache
 * directory, the one `@nodetool-ai/huggingface`'s download path writes to. */
async function getDefaultModelsDir(): Promise<string> {
  return getLlamaCppCacheDir();
}

/** HuggingFace hub cache root, from the resolver every hub reader shares. */
async function getHfHubCacheDir(): Promise<string | null> {
  return getConfigHfHubCacheDir();
}

/** A GGUF file discovered on disk. `id` is what gets loaded (a bare filename
 * inside the models directory, or an absolute path elsewhere); `name` is what
 * the model picker shows. */
interface LocalGgufModel {
  id: string;
  name: string;
}

/** A directory entry that is a GGUF file. Symlinks count: the HuggingFace hub
 * cache stores every snapshot file as a link into `blobs/`, so requiring a
 * plain file hid those models entirely. */
function isGgufEntry(entry: import("node:fs").Dirent): boolean {
  return (
    (entry.isFile() || entry.isSymbolicLink()) &&
    entry.name.toLowerCase().endsWith(".gguf")
  );
}

/** Absolute paths of every GGUF under `dir`. Sharded repos nest them a level
 * or two deep, so recurse — bounded, since hub snapshots are shallow. */
async function walkGgufFiles(
  fsp: typeof import("node:fs/promises"),
  path: typeof import("node:path"),
  dir: string,
  depth = 3
): Promise<string[]> {
  if (depth < 0) return [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (isGgufEntry(entry)) {
      out.push(full);
    } else if (entry.isDirectory()) {
      out.push(...(await walkGgufFiles(fsp, path, full, depth - 1)));
    }
  }
  return out;
}

/** {@link ggufFileIsLanguageModel}, remembered per file version: a model
 * folder can hold many large GGUFs. */
const probeLanguageModel = cachedFileProbe(ggufFileIsLanguageModel);

function asText(content: Message["content"]): string {
  if (isString(content)) return content;
  if (!content) return "";
  return content
    .filter(
      (c): c is MessageContent & { type: "text"; text: string } =>
        c.type === "text"
    )
    .map((c) => c.text)
    .join("\n");
}

/**
 * In-process llama.cpp provider backed by the native `node-llama-cpp` binding.
 * Unlike {@link LlamaProvider} (an HTTP client for a remote `llama-server`),
 * this runs inference directly in the backend process: no port, no health
 * check, no external process. Models are GGUF files loaded on demand and kept
 * in a small cache so switching models never restarts anything.
 *
 * Tool calling uses node-llama-cpp's native `functions` API: each
 * {@link ProviderTool} becomes a `defineChatSessionFunction` whose `handler`
 * either bridges to the harness's `onToolCall` (agentic loop — the library
 * runs the whole multi-call round internally and returns the final text) or,
 * when no `onToolCall` is supplied, records the call and aborts generation so
 * it can be returned to the caller unexecuted, matching every other
 * provider's `generateMessages`/`generateMessage` contract.
 */
export class NodeLlamaCppProvider extends BaseProvider {
  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return [
      "generate_embedding"
    ];
  }

  static requiredSecrets(): string[] {
    return [];
  }

  private readonly modelsDir?: string;
  private readonly modelFolders?: string;
  private readonly gpuBackend?: GpuBackend;

  constructor(
    secrets: {
      NODE_LLAMA_CPP_MODELS_DIR?: string;
      NODE_LLAMA_CPP_GPU_BACKEND?: string;
      MODEL_FOLDERS?: string;
    } = {}
  ) {
    super("node_llama_cpp");
    const env = typeof process !== "undefined" ? process.env : {};
    this.modelsDir =
      secrets.NODE_LLAMA_CPP_MODELS_DIR ||
      env.NODE_LLAMA_CPP_MODELS_DIR ||
      undefined;
    this.modelFolders =
      secrets.MODEL_FOLDERS || env.MODEL_FOLDERS || undefined;
    const backend = (
      secrets.NODE_LLAMA_CPP_GPU_BACKEND ||
      env.NODE_LLAMA_CPP_GPU_BACKEND ||
      ""
    ).toLowerCase();
    this.gpuBackend =
      backend === "metal" ||
      backend === "cuda" ||
      backend === "vulkan" ||
      backend === "cpu" ||
      backend === "auto"
        ? backend
        : undefined;
  }

  getContainerEnv() {
    return {};
  }

  async hasToolSupport(_model: string): Promise<boolean> {
    // node-llama-cpp's `functions` API constrains generation with a grammar
    // derived from each tool's schema, so every GGUF model gets real function
    // calling regardless of its chat template's native support.
    return true;
  }

  private async resolveModelsDir(): Promise<string> {
    return this.modelsDir ?? (await getDefaultModelsDir());
  }

  private getLlama(): Promise<NodeLlama> {
    return cacheOnce(_llamas, this.gpuBackend ?? "", async () => {
      const { getLlama } = await loadNodeLlamaCpp();
      const gpu: NodeLlamaOptions["gpu"] | undefined =
        this.gpuBackend === "cpu"
          ? false
          : this.gpuBackend === undefined
            ? undefined
            : this.gpuBackend;
      return getLlama(gpu === undefined ? undefined : { gpu });
    });
  }

  /** Resolve a model id (absolute path, `hf:<repo>/<file>`, or a GGUF
   * filename under the models directory) to a loaded model, shared
   * process-wide. */
  private async getOrLoadModel(model: string): Promise<NodeLlamaModel> {
    const path = await importNodeBuiltin<typeof import("node:path")>(
      "node:path"
    );
    if (!path) {
      throw new Error("node-llama-cpp provider requires a Node.js runtime");
    }
    const hfModel = parseHfModelId(model);
    let modelPath: string;
    if (hfModel) {
      const cached = await resolveHubFile(hfModel.repoId, hfModel.file);
      if (!cached) {
        throw new Error(
          `${hfModel.file} is not downloaded. Download it from ${hfModel.repoId} in the model picker.`
        );
      }
      modelPath = cached;
    } else {
      modelPath = path.isAbsolute(model)
        ? model
        : path.join(await this.resolveModelsDir(), model);
    }

    return cacheOnce(
      _models,
      `${this.gpuBackend ?? ""}\0${modelPath}`,
      async () => (await this.getLlama()).loadModel({ modelPath })
    );
  }

  /** Split a message array into a system prompt, the prior-turn history, and
   * the final user turn to prompt with. An assistant turn that called tools is
   * rejoined with its `tool` result messages into one model turn carrying
   * native `functionCall` items, so a resumed conversation replays prior calls
   * in the model's own syntax. */
  private buildChat(messages: Message[]) {
    const systemParts: string[] = [];
    for (const msg of messages) {
      if (msg.role === "system") systemParts.push(asText(msg.content));
    }

    const history: ChatHistoryItem[] = [];
    for (const [i, msg] of messages.entries()) {
      if (msg.role === "system" || msg.role === "tool") continue;
      if (msg.role === "assistant") {
        // Pair calls only with the tool results that follow this turn, so a
        // call id reused in another round can't pick up that round's result.
        const results = new Map<string, string>();
        for (let j = i + 1; j < messages.length; j++) {
          const next = messages[j];
          if (next.role !== "tool") break;
          if (next.toolCallId) results.set(next.toolCallId, asText(next.content));
        }
        const text = asText(msg.content);
        const response: (string | ChatModelFunctionCall)[] = text ? [text] : [];
        (msg.toolCalls ?? []).forEach((tc, index) => {
          response.push({
            type: "functionCall",
            name: tc.name,
            params: tc.args ?? {},
            result: results.get(tc.id) ?? "",
            startsNewChunk: index === 0
          });
        });
        history.push({ type: "model", response });
      } else {
        history.push({ type: "user", text: asText(msg.content) });
      }
    }

    // `prompt()` always appends a user turn, so the final user message becomes
    // the prompt text rather than part of the replayed history. When the
    // conversation ends on a tool result there is no trailing user turn — the
    // model is meant to continue from the function results already in history.
    let lastUserText = "";
    const last = history[history.length - 1];
    if (last?.type === "user") {
      lastUserText = last.text;
      history.pop();
    }

    return {
      systemPrompt: systemParts.filter(Boolean).join("\n"),
      history,
      lastUserText
    };
  }

  private async createSession(
    model: string,
    messages: Message[]
  ): Promise<{
    session: NodeLlamaChatSession;
    lastUserText: string;
    dispose: () => Promise<void>;
  }> {
    const { LlamaChatSession } = await loadNodeLlamaCpp();
    const loaded = await this.getOrLoadModel(model);
    const context = await loaded.createContext();
    const { systemPrompt, history, lastUserText } = this.buildChat(messages);
    const session = new LlamaChatSession({
      contextSequence: context.getSequence(),
      systemPrompt: systemPrompt || undefined
    });
    if (history.length > 0) {
      session.setChatHistory(
        systemPrompt
          ? [{ type: "system", text: systemPrompt }, ...history]
          : history
      );
    }
    return {
      session,
      lastUserText,
      dispose: () => context.dispose()
    };
  }

  /**
   * Build node-llama-cpp's native `functions` map from our provider-agnostic
   * tools. Each handler either bridges to `onToolCall` (the harness's
   * in-process tool executor — see {@link BaseProvider.generateLoop}'s
   * `executeTool`, which the caller wraps into this callback) so the whole
   * call-and-continue round happens inside this one `prompt()`, or — when no
   * executor is wired up — records the call and fires `stopGeneration` so the
   * (unexecuted) call can be returned to the caller like every other
   * provider's native tool calling.
   */
  private buildToolFunctions(
    tools: ProviderTool[],
    onToolCall: ((name: string, args: Record<string, unknown>) => Promise<string>) | undefined,
    defineChatSessionFunction: DefineChatSessionFunction,
    pendingCalls: ToolCall[],
    stopGeneration: () => void
  ): ChatSessionModelFunctions | undefined {
    if (tools.length === 0) return undefined;
    const functions: ChatSessionModelFunctions = {};
    for (const tool of tools) {
      functions[tool.name] = defineChatSessionFunction({
        description: tool.description,
        params: tool.inputSchema ?? { type: "object", properties: {} },
        handler: async (params: Record<string, unknown>) => {
          if (onToolCall) {
            return await onToolCall(tool.name, params);
          }
          // Ids must be unique across rounds: history replay pairs each call
          // with its result by id, so a per-call `call_1` made every earlier
          // call replay with the latest result.
          toolCallSeq += 1;
          pendingCalls.push({
            id: `call_${Date.now().toString(36)}_${toolCallSeq}`,
            name: tool.name,
            args: params
          });
          stopGeneration();
          return "";
        }
      });
    }
    return functions;
  }

  async *generateMessages(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    onToolCall?: (
      name: string,
      args: Record<string, unknown>
    ) => Promise<string>;
    signal?: AbortSignal;
  }): AsyncGenerator<ProviderStreamItem> {
    const { model, tools = [], maxTokens = DEFAULT_MAX_TOKENS, onToolCall } = args;
    const { session, lastUserText, dispose } = await this.createSession(
      model,
      args.messages
    );

    this.recordRequestPayload({ model, messages: args.messages, maxTokens });

    const { defineChatSessionFunction } = await loadNodeLlamaCpp();
    const pendingCalls: ToolCall[] = [];
    const stopSignal = new AbortController();
    const functions = this.buildToolFunctions(
      tools,
      onToolCall,
      defineChatSessionFunction,
      pendingCalls,
      () => stopSignal.abort()
    );
    const signal = args.signal
      ? AbortSignal.any([args.signal, stopSignal.signal])
      : stopSignal.signal;

    const queue: string[] = [];
    let resolveNext: (() => void) | null = null;
    let done = false;
    let error: unknown = null;

    const promptPromise = session
      .prompt(lastUserText, {
        maxTokens,
        temperature: args.temperature,
        topP: args.topP,
        signal,
        functions,
        stopOnAbortSignal: true,
        onTextChunk: (chunk: string) => {
          queue.push(chunk);
          resolveNext?.();
        }
      })
      .catch((e: unknown) => {
        // `stopOnAbortSignal` only suppresses the abort when the model had
        // already produced text (node-llama-cpp's `res.length === 0` guard), so
        // a call emitted with no preceding prose still rejects. That abort is
        // ours and means success: the call was captured.
        if (stopSignal.signal.aborted && !args.signal?.aborted) return "";
        error = e;
        return "";
      })
      .finally(() => {
        done = true;
        resolveNext?.();
      });

    try {
      while (!done || queue.length > 0) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => {
            resolveNext = resolve;
          });
          resolveNext = null;
          continue;
        }
        const content = queue.shift()!;
        const out: Chunk = { type: "chunk", content, done: false };
        yield out;
      }

      await promptPromise;
      if (error)
        throw error instanceof Error ? error : new Error(String(error));

      const doneChunk: Chunk = { type: "chunk", content: "", done: true };
      yield doneChunk;

      for (const tc of pendingCalls) {
        yield tc;
      }
    } finally {
      await dispose();
    }
  }

  async generateMessage(args: {
    messages: Message[];
    model: string;
    tools?: ProviderTool[];
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    onToolCall?: (
      name: string,
      args: Record<string, unknown>
    ) => Promise<string>;
    signal?: AbortSignal;
  }): Promise<Message> {
    let content = "";
    const toolCalls: ToolCall[] = [];
    for await (const item of this.generateMessages(args)) {
      if ("args" in item) toolCalls.push(item);
      else if ("content" in item && isString(item.content))
        content += item.content;
    }
    return {
      role: "assistant",
      content,
      toolCalls: toolCalls.length ? toolCalls : null
    };
  }

  async generateEmbedding(args: {
    text: string | string[];
    model: string;
    dimensions?: number;
  }): Promise<number[][]> {
    const loaded = await this.getOrLoadModel(args.model);
    const ctx = await loaded.createEmbeddingContext();
    try {
      const texts = Array.isArray(args.text) ? args.text : [args.text];
      const out: number[][] = [];
      for (const text of texts) {
        const embedding = await ctx.getEmbeddingFor(text);
        out.push([...embedding.vector]);
      }
      return out;
    } finally {
      await ctx.dispose();
    }
  }

  async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    return this.withRecommended(listedChatGgufs());
  }

  async getAvailableEmbeddingModels(): Promise<EmbeddingModel[]> {
    return this.withRecommended(RECOMMENDED_EMBEDDING_GGUFS);
  }

  /**
   * The recommended models, which the picker offers to download, then every
   * other GGUF on disk. A downloaded recommended file keeps its `hf:` id, so
   * it is listed once.
   */
  private async withRecommended(
    recommended: readonly RecommendedGguf[]
  ): Promise<LanguageModel[]> {
    const cachedPaths = new Set<string>();
    const listed: LanguageModel[] = [];
    for (const model of recommended) {
      const cached = await resolveHubFile(model.repoId, model.file);
      if (cached) cachedPaths.add(cached);
      listed.push({
        id: recommendedGgufId(model),
        name: model.name,
        provider: "node_llama_cpp",
        adapter: recommendedGgufAdapter(model)
      });
    }
    for (const model of await this.scanGgufFiles()) {
      if (!cachedPaths.has(model.id)) {
        listed.push({ ...model, provider: "node_llama_cpp" });
      }
    }
    return listed;
  }

  /**
   * List the GGUF models available locally: the flat llama.cpp cache (or
   * `NODE_LLAMA_CPP_MODELS_DIR`), the HuggingFace hub cache that the app's
   * model downloader writes to, and the `MODEL_FOLDERS` setting's folders.
   * Without the hub cache, a GGUF pulled from a HuggingFace repo was never
   * selectable.
   */
  private async scanGgufFiles(): Promise<LocalGgufModel[]> {
    const models = [
      ...(await this.scanModelsDir()),
      ...(await this.scanHfHubCache()),
      ...(await this.scanModelFolders())
    ];
    // A models directory pointed at the hub cache would surface both views.
    const seen = new Set<string>();
    return models
      .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** GGUFs sitting directly in the configured/default models directory. */
  private async scanModelsDir(): Promise<LocalGgufModel[]> {
    const fsp = await importNodeBuiltin<typeof import("node:fs/promises")>(
      "node:fs/promises"
    );
    const pathModule = await importNodeBuiltin<typeof import("node:path")>(
      "node:path"
    );
    if (!fsp || !pathModule) return [];
    const { join } = pathModule;
    const dir = await this.resolveModelsDir();
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: LocalGgufModel[] = [];
    for (const entry of entries.filter((e) => isGgufEntry(e))) {
      if ((await ggufFileIsLanguageModel(join(dir, entry.name))) === false) continue;
      out.push({ id: entry.name, name: entry.name });
    }
    return out;
  }

  /**
   * GGUFs inside the HuggingFace hub cache, which stores them as
   * `models--<org>--<repo>/snapshots/<sha>/<file>.gguf`. Those entries are
   * symlinks into `blobs/`, so the walk must accept symlinks. Ids are absolute
   * paths — {@link getOrLoadModel} loads those directly.
   */
  private async scanHfHubCache(): Promise<LocalGgufModel[]> {
    const fsp = await importNodeBuiltin<typeof import("node:fs/promises")>(
      "node:fs/promises"
    );
    const path = await importNodeBuiltin<typeof import("node:path")>(
      "node:path"
    );
    if (!fsp || !path) return [];
    const hubDir = await getHfHubCacheDir();
    if (!hubDir) return [];

    let repos: import("node:fs").Dirent[];
    try {
      repos = await fsp.readdir(hubDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const out: LocalGgufModel[] = [];
    for (const repo of repos) {
      if (!repo.isDirectory() || !repo.name.startsWith("models--")) continue;
      // `models--org--repo` → `org/repo`; a repo with no org has one segment.
      const label = repo.name.slice("models--".length).split("--").join("/");
      const snapshots = path.join(hubDir, repo.name, "snapshots");
      for (const file of await walkGgufFiles(fsp, path, snapshots)) {
        // Diffusion weights and vision projectors share the cache and the
        // file format. A chat picker must not offer them.
        if ((await ggufFileIsLanguageModel(file)) === false) continue;
        out.push({
          id: file,
          name: `${path.basename(file)} (${label})`
        });
      }
    }
    return out;
  }

  /**
   * GGUFs anywhere under the configured model folders, such as a ComfyUI
   * `models` folder. Ids are absolute paths. The name carries the parent
   * folder, which tells apart same-named files in different subfolders.
   */
  private async scanModelFolders(): Promise<LocalGgufModel[]> {
    const path = await importNodeBuiltin<typeof import("node:path")>(
      "node:path"
    );
    if (!path) return [];
    const folders = await modelFolders(this.modelFolders);
    const out: LocalGgufModel[] = [];
    for (const file of await findModelFiles(folders, [".gguf"])) {
      if ((await probeLanguageModel(file)) === false) continue;
      out.push({
        id: file,
        name: `${path.basename(file)} (${path.basename(path.dirname(file))})`
      });
    }
    return out;
  }

  isContextLengthError(error: unknown): boolean {
    const msg = String(error).toLowerCase();
    return (
      msg.includes("context length") ||
      msg.includes("context window") ||
      msg.includes("context size") ||
      msg.includes("token limit") ||
      msg.includes("out of memory")
    );
  }
}
