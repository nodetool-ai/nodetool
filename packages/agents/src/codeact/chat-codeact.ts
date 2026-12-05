/**
 * CodeAct for chat turns — the adapter a chat runner uses to make sandboxed
 * JavaScript the action space of a turn.
 *
 * A chat toolbelt is not a `Tool[]`: it mixes server tools with client (`ui_*`)
 * tools that exist here only as schemas, and every call must go through the
 * chat runner's own router (permission gate, client round-trips over the
 * ToolBridge, asset materialization). So instead of `buildToolBridge`, this
 * session routes every imported belt name to a caller-supplied `executeTool` and
 * leaves the routing where it is. Everything else matches the step executor:
 * one `execute_code` provider tool, `nodetool.searchTools()` for the deferred
 * long tail, and an observation envelope as the tool result. Results a later
 * turn needs go through memory (`nodetool.memory.*`).
 *
 * When the belt carries the `ui_*` workflow document tools, actions also get
 * the graph object model (`openWorkflow()` — see graph-model.ts), so graph and
 * node editing happens on a JS object model committed through the same tools.
 */

import {
  getProcessSandboxModuleCatalog,
  type ProcessingContext,
  type SandboxModuleCatalog
} from "@nodetool-ai/runtime";
import {
  runInSandbox,
  type RunSandboxOptions,
  type SandboxClock
} from "../js-sandbox.js";
import { resolveRefBytes } from "../sandbox-media-ref.js";
import { inferImageMime, persistOutput } from "../tools/asset-persist.js";
import type { CapabilityRun } from "../capabilities/types.js";
import { sandboxCapabilitySpecifier } from "@nodetool-ai/protocol";

import { capabilityModuleOf } from "../capabilities/registry.js";
import {
  graftedModuleFor,
  mountCapabilityModules,
  type MountCapabilityModulesOptions
} from "./capability-modules.js";
import { stripImagePayload } from "../tools/image-injection.js";
import type { Tool } from "../tools/base-tool.js";
import { searchTools } from "../tools/tool-search.js";
import { truncateToolResult } from "../constants.js";
import { buildCodeActSystemPrompt, buildCodeActTurnSection } from "./prompt.js";
import {
  mountActionModules,
  packagePromptLines,
  sessionAllowedPackages,
  withGamePackage
} from "./sandbox-packages.js";
import {
  SANDBOX_PACKAGE_DOCS_TOOL_NAME,
  SANDBOX_PACKAGE_LIST_TOOL_NAME,
  sandboxPackageDocsTool,
  sandboxPackageListTool
} from "../capabilities/packs.js";
import { GRAPH_DSL_PACKAGE, withGraphDslPackage } from "./graph-dsl-package.js";
import { FLOW_PACKAGE, withFlowPackage } from "./flow-package.js";
import { withTimelinePackage } from "./timeline-package.js";
import {
  FABRIC_PACKAGE,
  FABRIC_PROMPT_SECTION,
  withFabricPackage
} from "./fabric-package.js";
import {
  CODEACT_PRELUDE,
  DEFAULT_MAX_TOOL_CALLS_PER_ACTION,
  createSignatureDisclosure,
  extractErrorPayload,
  isArgumentValidationFailure,
  toTransferable,
  toolSearchDetail,
  toolSearchHit,
  type SignatureDisclosure,
  type ToolSearchHit,
  type ToolSignatureSource
} from "./tool-api.js";
import {
  CODEACT_DEFER_THRESHOLD,
  CODEACT_RESIDENT_TOOL_NAMES,
  DEFAULT_CODEACT_ACTION_TIMEOUT_MS
} from "./codeact-executor.js";
import {
  admitCodeAction,
  EXECUTE_CODE_INPUT_SCHEMA,
  EXECUTE_CODE_TOOL_NAME
} from "./execute-code-contract.js";
import { actionTimeoutMs } from "./context-control.js";
import {
  GRAPH_MODEL_PRELUDE,
  GRAPH_MODEL_TOOL_NAMES,
  hasGraphModelTools
} from "./graph-model.js";
import { actionLineOffset, annotateFailure } from "./action-diagnostics.js";
import { dslSourceLineGlobals } from "../graph-dsl-source-lines.js";
import {
  buildNodetoolApiPromptSection,
  hasNodetoolApiTools,
  nodetoolApiCoveredToolNames,
  renderNodetoolNamespaceLine
} from "./nodetool-api.js";
import {
  mergeCapabilityFacades,
  prepareNodetoolModules
} from "./nodetool-api-modules.js";
import {
  isFiniteNumber,
  isNonEmptyString,
  isObjectLike,
  isRecord,
  isString
} from "../utils/type-guards.js";

export interface ChatCodeActToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ChatCodeActSessionOptions {
  /** False only when the host already includes the shared product knowledge. */
  includeProductKnowledge?: boolean;
  /** The full chat toolbelt as schemas (server + client tools alike). */
  tools: ToolSignatureSource[];
  /**
   * The chat runner's tool router. Receives a synthetic call id
   * (`codeact_<n>`); returns whatever the router returns — a JSON string, a
   * plain value, or `MessageContent[]` blocks (flattened to their text here).
   */
  executeTool: (call: ChatCodeActToolCall) => Promise<unknown>;
  /**
   * @deprecated Chat code never receives the ProcessingContext directly.
   * Capabilities that need it must go through the gated tool router.
   */
  context?: ProcessingContext;
  signal?: AbortSignal;
  /** Wall-clock limit per code action. Defaults to {@link DEFAULT_CODEACT_ACTION_TIMEOUT_MS}. */
  actionTimeoutMs?: number;
  /** Tool calls one action may consume. Default 50. */
  maxToolCallsPerAction?: number;
  /**
   * The host offers `edit_context` and stamps the meter on tool results
   * through a `ContextEditor`, so the prompt describes both. Default false.
   */
  contextEditing?: boolean;
  /** Tools documented in full; defaults to {@link CODEACT_RESIDENT_TOOL_NAMES}. */
  residentToolNames?: Iterable<string>;
  /**
   * Tools documented in full for this turn only, in
   * {@link ChatCodeActSession.turnPromptSection} rather than the system
   * section, which lists them by name with the other deferred tools. For what
   * changes between turns of one thread, such as the focused document's
   * `ui_<type>_*` set: kept out of the system section, it leaves that section
   * byte-identical across the thread, so a provider's prompt cache and
   * resumable session survive a change of focus.
   */
  turnToolNames?: Iterable<string>;
  /**
   * The `nodetool.*` namespace of the focused document, such as `sketches`.
   * Its full entry goes in {@link ChatCodeActSession.turnPromptSection}. The
   * system section keeps the one-line summary of every namespace.
   */
  turnNamespace?: string;
  /**
   * Tools the caller also offers as ordinary provider tools. They stay on the
   * belt — code composes them — but the prompt documents them as direct calls
   * instead of repeating their catalog signature.
   */
  directToolNames?: Iterable<string>;
  /**
   * The action's wall clock, which the host stops while a bridged call waits on
   * the user (a permission prompt). Without it, the time a person spends
   * deciding is charged to the action budget and the program is killed
   * mid-wait; the answer then resolves nothing.
   */
  clock?: SandboxClock;
  /**
   * Sandbox package specifiers this chat session consents to. Defaults to
   * none: a chat turn's code is model-written, so nothing is importable until
   * the caller names what the session allows.
   */
  sandboxPackages?: readonly string[];
  /**
   * Further specifiers this turn alone consents to, such as those the focused
   * document grants. Importable like {@link sandboxPackages}, but documented in
   * {@link ChatCodeActSession.turnPromptSection} so the system section stays
   * the same across the thread.
   */
  turnSandboxPackages?: readonly string[];
  /**
   * Catalog the allowed specifiers resolve through. Defaults to the process
   * catalog the host installed — a chat session gets no ProcessingContext, so
   * there is no other place to read one from. Pass `null` to resolve nothing.
   */
  sandboxModuleCatalog?: SandboxModuleCatalog | null;
  /**
   * The session's capability run. With one, an action may import NodeTool's
   * own modules (`@nodetool-ai/sandbox-nodetool/<namespace>`), which land on
   * `run.invoke` — the same gate, lookup and implementation the belt reaches.
   * Without one nothing is mounted and such an import is refused by name.
   */
  capabilityRun?: CapabilityRun;
  /** Observability hook — fires before each bridged tool executes. */
  onToolCall?: (record: {
    name: string;
    args: Record<string, unknown>;
  }) => void;
}

export interface ChatCodeActSession {
  /** The one provider tool the chat turn exposes in codeact mode. */
  providerTool: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  };
  /** Appended to the chat system prompt: contract, catalog, sandbox summary. */
  systemPromptSection: string;
  /**
   * What only this turn adds: the signatures of
   * {@link ChatCodeActSessionOptions.turnToolNames} and the lines of
   * {@link ChatCodeActSessionOptions.turnSandboxPackages}. Empty when there is
   * none. The host sends it with the turn's message, not in the system prompt.
   */
  turnPromptSection: string;
  /** Run one code action; returns the observation envelope as JSON text. */
  executeAction(args: Record<string, unknown>): Promise<string>;
  /** Bridged tool calls consumed so far this turn (across actions). */
  toolCallCount(): number;
}

/** The guest's bridge into one bridged tool call. */
type CallTool = (
  name: unknown,
  argsJson: unknown
) => Promise<{ ok: true; result: unknown } | { ok: false; error: string }>;

interface ActionObservation {
  ok: boolean;
  /** Type errors in a graph program; the action ran regardless. */
  typeWarnings?: string;
  result?: unknown;
  error?: string;
  stack?: string;
  logs?: string[];
  toolCalls: number;
}

/**
 * The calls a failed action completed before it threw. Their effects persist,
 * and a model that retries the whole action repeats them: an image generated
 * twice, a node added twice.
 */
export function completedCallsNote(completed: readonly string[]): string | null {
  if (completed.length === 0) return null;
  const counts = new Map<string, number>();
  for (const name of completed) counts.set(name, (counts.get(name) ?? 0) + 1);
  const list = [...counts.entries()]
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(", ");
  return (
    `Before the error, this action completed ${completed.length} tool ` +
    `call${completed.length === 1 ? "" : "s"}: ${list}. Their effects persist. ` +
    "Read the current state, then do only what is still missing."
  );
}

/**
 * What the router returns is transcript-shaped (JSON strings, content
 * blocks); the guest wants values. Parse JSON strings and flatten
 * `MessageContent[]` to their text.
 */
function normalizeToolResult(raw: unknown): unknown {
  if (isString(raw)) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return JSON.parse(trimmed) as unknown;
      } catch {
        return raw;
      }
    }
    return raw;
  }
  if (
    Array.isArray(raw) &&
    raw.length > 0 &&
    raw.every(
      (block) =>
        isObjectLike(block) && isString((block as { type?: unknown }).type)
    )
  ) {
    const texts = raw
      .map((block) => (block as { text?: unknown }).text)
      .filter((text): text is string => typeof text === "string");
    if (texts.length > 0) return texts.join("\n");
  }
  return raw;
}

export function createChatCodeActSession(
  options: ChatCodeActSessionOptions
): ChatCodeActSession {
  const sandboxModuleCatalog =
    options.sandboxModuleCatalog !== undefined
      ? options.sandboxModuleCatalog
      : getProcessSandboxModuleCatalog();

  // Authoring a graph is a package, not a builder: a turn whose belt can save,
  // validate and run a workflow gets the DSL pack on its allowlist, provided
  // this machine installed it.
  const threadPackages = withTimelinePackage(
    withGamePackage(
      withFlowPackage(
        withFabricPackage(
          withGraphDslPackage(
            sessionAllowedPackages(options.sandboxPackages),
            options.tools.map((t) => t.name),
            sandboxModuleCatalog
          ),
          sandboxModuleCatalog
        ),
        sandboxModuleCatalog
      ),
      options.tools.map((t) => t.name),
      sandboxModuleCatalog
    ),
    sandboxModuleCatalog
  );
  const turnPackages = sessionAllowedPackages(
    options.turnSandboxPackages
  ).filter((specifier) => !threadPackages.includes(specifier));
  // Everything importable this turn. The prompt sections below read the
  // thread's part from the system section and the turn's part from the turn
  // section, and decide what to print from the thread's part alone, so a
  // change of focus never reaches the system prompt.
  const sandboxPackages = [...threadPackages, ...turnPackages];
  const withGraphDsl = threadPackages.includes(GRAPH_DSL_PACKAGE);
  const withFlow = threadPackages.includes(FLOW_PACKAGE);
  const withFabric = threadPackages.includes(FABRIC_PACKAGE);

  // A session that allows packages can read what they document. The tool runs
  // in-session rather than through the chat router: it needs no permission gate
  // and no client round trip, only the allowlist and the catalog this session
  // already resolves its imports through. A catalog that serves no skill answers
  // `package_docs_unavailable` — the prompt never advertises a call that cannot
  // be made.
  const docsTool =
    threadPackages.length > 0 &&
    !options.tools.some((t) => t.name === SANDBOX_PACKAGE_DOCS_TOOL_NAME)
      ? sandboxPackageDocsTool(sandboxPackages, sandboxModuleCatalog)
      : null;
  // Discovery covers what the allowlist does not: a pack installed here but not
  // allowed is listed as such, so the model reports it instead of writing an
  // import that gets refused.
  const listTool =
    (sandboxPackages.length > 0 ||
      (sandboxModuleCatalog?.summaries().length ?? 0) > 0) &&
    !options.tools.some((t) => t.name === SANDBOX_PACKAGE_LIST_TOOL_NAME)
      ? sandboxPackageListTool(
          sandboxPackages,
          sandboxModuleCatalog,
          options.capabilityRun !== undefined
        )
      : null;
  // Tools this session answers itself, without the chat router.
  const inSession = new Map<string, Tool>();
  for (const tool of [docsTool, listTool]) {
    if (tool !== null) inSession.set(tool.name, tool);
  }
  const belt: ToolSignatureSource[] = [...options.tools, ...inSession.values()];

  const toolNames = belt.map((t) => t.name);
  const byName = new Map(belt.map((t) => [t.name, t]));
  // What this session's belt makes importable, and from where.
  //
  // A belt name a capability module owns is grafted onto that namespace: with
  // no capability run there is nothing else to serve the import, and with one
  // the registry's own export wins, so the graft only ever adds reach. A
  // client `ui_*` tool is a JSON schema routed back to the browser and owned
  // by no module, so it goes under `ui`; anything else a session added goes
  // under `session`. Every belt name is importable — the retired `tools`
  // global is not replaced by a second way of reaching some of them.
  const graftedSpecifiers = new Map<string, string>();
  /** Belt name → namespace, for the guest's retired-`tools` thrower. */
  const graftedModules: Record<string, string> = {};
  const graftExports = new Map<string, string[]>();
  for (const tool of belt) {
    const module =
      capabilityModuleOf(tool.name) ??
      graftedModuleFor(tool.name);
    graftedSpecifiers.set(tool.name, sandboxCapabilitySpecifier(module));
    graftedModules[tool.name] = module;
    const names = graftExports.get(module);
    if (names === undefined) graftExports.set(module, [tool.name]);
    else names.push(tool.name);
  }
  const sessionModulesFor = (callTool: CallTool) =>
    [...graftExports.entries()].map(([module, exports]) => ({
      module,
      exports,
      call: async (name: string, args: unknown) => {
        const r = await callTool(name, JSON.stringify(args ?? {}));
        if (r.ok !== true) throw new Error(r.error);
        return r.result;
      }
    }));
  const maxCallsPerAction =
    options.maxToolCallsPerAction ?? DEFAULT_MAX_TOOL_CALLS_PER_ACTION;
  const withGraphModel = hasGraphModelTools(toolNames);
  const toolCallIdPrefix = globalThis.crypto.randomUUID();

  // Uncommitted graph-model op queues, carried across the turn's actions.
  // Internal plumbing for `openWorkflow()` — durable results belong in
  // memory (`nodetool.memory.*`).
  const graphQueues: Record<string, unknown> = {};
  let totalCalls = 0;

  // Each action counts its own calls and discloses each tool's signature on
  // its own. An MCP client can run two actions on one session at once, so a
  // session-wide counter reset at each start let one action's start lift the
  // other's budget.
  const callToolFor = (action: {
    calls: number;
    disclosure: SignatureDisclosure;
    completed: string[];
  }): CallTool => async (
    name,
    argsJson
  ) => {
    try {
      if (!isString(name) || !byName.has(name)) {
        return {
          ok: false,
          error: `Unknown tool "${String(name)}". Use nodetool.searchTools() to discover tools.`
        };
      }
      if (action.calls >= maxCallsPerAction) {
        return {
          ok: false,
          error:
            `Tool-call budget for this action exhausted (max ${maxCallsPerAction} ` +
            `calls). Return an intermediate result and continue in the next action.`
        };
      }
      action.calls++;
      totalCalls++;

      let args: Record<string, unknown> = {};
      if (isNonEmptyString(argsJson)) {
        try {
          const parsed = JSON.parse(argsJson) as unknown;
          if (isRecord(parsed)) {
            args = parsed as Record<string, unknown>;
          } else if (parsed !== null) {
            return {
              ok: false,
              error: `tools.${name}: arguments must be an object`
            };
          }
        } catch {
          return {
            ok: false,
            error: `tools.${name}: arguments must be JSON-serializable`
          };
        }
      }

      options.onToolCall?.({ name, args });
      const own = inSession.get(name);
      const raw =
        own !== undefined
          ? await own.process(
              options.context ?? ({} as ProcessingContext),
              args
            )
          : await options.executeTool({
              id: `codeact_${toolCallIdPrefix}_${totalCalls}`,
              name,
              args
            });
      // Pixels never fit the observation envelope: base64 in a JSON result
      // burns the context and the model still cannot see it. `view_image`
      // stays a direct provider tool for exactly that reason, so any
      // image payload a sandbox call returns is dropped to its handle here.
      const value = stripImagePayload(normalizeToolResult(raw));
      const errorPayload = extractErrorPayload(value);
      if (errorPayload !== null) {
        const message = isArgumentValidationFailure(value)
          ? action.disclosure.withSignature(byName.get(name), errorPayload)
          : errorPayload;
        return { ok: false, error: `tools.${name}: ${message}` };
      }
      action.completed.push(name);
      return { ok: true, result: toTransferable(value) };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const tool = isString(name) ? byName.get(name) : undefined;
      return {
        ok: false,
        error: isArgumentValidationFailure(e)
          ? action.disclosure.withSignature(tool, message)
          : message
      };
    }
  };

  const finishBridge = async (): Promise<{ ok: false; error: string }> => ({
    ok: false,
    error:
      "finish() does not exist in chat. Reply to the user with a normal " +
      "assistant message (no tool call) when the work is done."
  });

  const searchCatalog = belt.map((t) => ({
    name: t.name,
    description: t.description ?? ""
  }));
  const searchToolsBridge = async (
    query: unknown,
    maxResults: unknown
  ): Promise<
    { ok: true; result: ToolSearchHit[] } | { ok: false; error: string }
  > => {
    try {
      const text = String(query ?? "");
      const limit = isFiniteNumber(maxResults)
        ? Math.max(1, Math.min(50, Math.floor(maxResults)))
        : text.trim().startsWith("+")
          ? 40
          : 5;
      const detail = toolSearchDetail(text);
      const hits = searchTools(searchCatalog, text, limit).map(
        (entry): ToolSearchHit =>
          toolSearchHit(
            byName.get(entry.name) as ToolSignatureSource,
            capabilityModuleOf(entry.name) ??
              graftedModuleFor(entry.name),
            detail
          )
      );
      return { ok: true, result: hits };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

  // Tools an object model wraps are documented once, as `nodetool.*` /
  // `openWorkflow()` — not again as raw signatures in the catalog. They stay
  // callable through the bridge (and findable via searchTools).
  const withNodetoolApi = hasNodetoolApiTools(toolNames);
  const covered = new Set<string>();
  if (withNodetoolApi) {
    for (const name of nodetoolApiCoveredToolNames(toolNames)) {
      covered.add(name);
    }
  }
  if (withGraphModel) {
    for (const name of GRAPH_MODEL_TOOL_NAMES) covered.add(name);
  }
  // Tools the caller also offers top level are documented there, not here.
  for (const name of options.directToolNames ?? []) covered.add(name);
  const catalogTools = belt.filter((t) => !covered.has(t.name));

  // Progressive disclosure, mirroring the step executor's split.
  const residentNames = new Set(
    options.residentToolNames ?? CODEACT_RESIDENT_TOOL_NAMES
  );
  let resident: ToolSignatureSource[];
  let deferred: ToolSignatureSource[];
  const turnNames = new Set(options.turnToolNames ?? []);
  let turnTools: ToolSignatureSource[] = [];
  if (catalogTools.length <= CODEACT_DEFER_THRESHOLD) {
    resident = [...catalogTools];
    deferred = [];
  } else {
    resident = catalogTools.filter((t) => residentNames.has(t.name));
    deferred = catalogTools.filter((t) => !residentNames.has(t.name));
    turnTools = deferred.filter((t) => turnNames.has(t.name));
  }

  const nodetoolApiSection = withNodetoolApi
    ? buildNodetoolApiPromptSection(toolNames, {
        graphDsl: withGraphDsl,
        nativeFlow: withFlow
      })
    : "";
  // The graph object model (`openWorkflow()`) is documented in the workflow
  // guide a chat host sends with a workflow-focused turn, not here: most chat
  // turns edit no graph, and the system section is sent with every request.
  const extraSections: string[] = [];
  if (nodetoolApiSection) extraSections.push(nodetoolApiSection);
  if (withFabric) extraSections.push(FABRIC_PROMPT_SECTION);

  const systemPromptSection = buildCodeActSystemPrompt({
    includeProductKnowledge: options.includeProductKnowledge ?? true,
    tools: resident,
    deferredTools: deferred,
    graftedSpecifiers,
    variant: "chat",
    contextEditing: options.contextEditing === true,
    directToolNames: options.directToolNames
      ? [...options.directToolNames]
      : undefined,
    extraSections,
    packageLines: packagePromptLines(threadPackages, sandboxModuleCatalog),
    packageDocsTool: byName.has(SANDBOX_PACKAGE_DOCS_TOOL_NAME),
    packageListTool: byName.has(SANDBOX_PACKAGE_LIST_TOOL_NAME)
  });

  const turnPromptSection = buildCodeActTurnSection({
    tools: turnTools,
    graftedSpecifiers,
    packageLines: packagePromptLines(turnPackages, sandboxModuleCatalog),
    namespaceEntry:
      withNodetoolApi && options.turnNamespace
        ? renderNodetoolNamespaceLine(options.turnNamespace, toolNames)
        : ""
  });

  const preludeParts = [CODEACT_PRELUDE];
  if (withGraphModel) preludeParts.push(GRAPH_MODEL_PRELUDE);
  const prelude = preludeParts.join("\n");

  const executeAction = async (
    args: Record<string, unknown>
  ): Promise<string> => {
    const code = isString(args?.["code"]) ? args["code"] : "";
    if (!code.trim()) {
      return JSON.stringify({
        ok: false,
        error: "execute_code: `code` must be a non-empty string",
        toolCalls: 0
      } satisfies ActionObservation);
    }
    // Auto mode's one question, asked before the program runs.
    const admission = await admitCodeAction(options.capabilityRun?.gate, args);
    if (!admission.allowed) {
      return JSON.stringify({
        ok: false,
        error: admission.error,
        toolCalls: 0
      } satisfies ActionObservation);
    }
    const action = {
      calls: 0,
      disclosure: createSignatureDisclosure(),
      completed: [] as string[]
    };
    const callTool = callToolFor(action);
    const sessionModules = sessionModulesFor(callTool);
    const mountOptions: MountCapabilityModulesOptions = {
      disclosure: action.disclosure,
      onCallCompleted: (name) => action.completed.push(name)
    };
    if (options.signal !== undefined) mountOptions.signal = options.signal;
    if (sessionModules.length > 0) mountOptions.session = sessionModules;
    const platform = await mountCapabilityModules(
      code,
      options.capabilityRun,
      mountOptions
    );
    if (!platform.ok) {
      return JSON.stringify({
        ok: false,
        error: platform.error,
        toolCalls: 0
      } satisfies ActionObservation);
    }
    const preparedApi = prepareNodetoolModules(code);
    if (!preparedApi.ok) {
      return JSON.stringify({
        ok: false,
        error: preparedApi.error,
        toolCalls: 0
      } satisfies ActionObservation);
    }
    const effectivePrelude = `${preparedApi.imports}${prelude}`;
    const mergedCapabilities = mergeCapabilityFacades(
      platform.mount,
      preparedApi.facades
    );
    const mount = mountActionModules(
      code,
      sandboxPackages,
      sandboxModuleCatalog,
      new Set(platform.mount?.facades.keys() ?? [])
    );
    if (!mount.ok) {
      return JSON.stringify({
        ok: false,
        error: mount.error,
        toolCalls: 0
      } satisfies ActionObservation);
    }

    const context = options.context;
    const resolveMediaRef = context
      ? (where: string, ref: unknown) =>
          resolveRefBytes(
            where,
            ref as Parameters<typeof resolveRefBytes>[1],
            context
          )
      : undefined;
    const promoteMedia = context
      ? async (
          type: "image" | "audio" | "video",
          bytes: Uint8Array,
          opts?: Record<string, unknown>
        ) => {
          const mime =
            isString(opts?.mimeType) && opts.mimeType
              ? opts.mimeType
              : type === "image"
                ? inferImageMime(bytes)
                : type === "audio"
                  ? "audio/wav"
                  : "video/mp4";
          const filename = isString(opts?.filename)
            ? opts.filename
            : isString(opts?.name)
              ? opts.name
              : undefined;
          const persistOptions: Parameters<typeof persistOutput>[2] = {
            namePrefix: type,
            mime
          };
          if (filename !== undefined) persistOptions.outputFile = filename;
          const saved = await persistOutput(context, bytes, persistOptions);
          if (!saved.asset_uri && !saved.path) {
            throw new Error(
              `nodetool.media.to${
                type[0].toUpperCase() + type.slice(1)
              }: cannot save an asset in this run`
            );
          }
          return saved;
        }
      : undefined;

    const sandboxOptions: RunSandboxOptions = {
      code: `${effectivePrelude}\n${code}`,
      timeoutMs: actionTimeoutMs(
        args,
        options.actionTimeoutMs ?? DEFAULT_CODEACT_ACTION_TIMEOUT_MS
      ),
      signal: options.signal,
      clock: options.clock,
      limits: { maxFetchCalls: 0 },
      modules: mount.modules,
      capabilities: mergedCapabilities,
      globals: {
        __callTool: callTool,
        __toolNames: toolNames,
        __toolModules: graftedModules,
        __finish: finishBridge,
        __searchTools: searchToolsBridge,
        __graphQueues: graphQueues,
        ...dslSourceLineGlobals(actionLineOffset(effectivePrelude, code), code)
      }
    };
    if (resolveMediaRef !== undefined) {
      sandboxOptions.resolveMediaRef = resolveMediaRef;
    }
    if (promoteMedia !== undefined) sandboxOptions.promoteMedia = promoteMedia;

    const outcome = await runInSandbox(sandboxOptions);

    const observation: ActionObservation = {
      ok: outcome.success,
      toolCalls: action.calls
    };
    if (mount.typeWarnings !== undefined) {
      observation.typeWarnings = mount.typeWarnings;
    }
    if (outcome.success) {
      if (outcome.result !== undefined) observation.result = outcome.result;
    } else {
      Object.assign(
        observation,
        annotateFailure(outcome.error, outcome.stack, effectivePrelude, code)
      );
      const ran = completedCallsNote(action.completed);
      if (ran !== null) observation.error = `${observation.error ?? ""}\n${ran}`;
    }
    if (outcome.logs && outcome.logs.length > 0) {
      observation.logs = outcome.logs;
    }
    return truncateToolResult(JSON.stringify(observation));
  };

  return {
    providerTool: {
      name: EXECUTE_CODE_TOOL_NAME,
      description:
        "Run a JavaScript action in the sandbox. Its return value, logs and " +
        "error are the result.",
      inputSchema: EXECUTE_CODE_INPUT_SCHEMA
    },
    systemPromptSection,
    turnPromptSection,
    executeAction,
    toolCallCount: () => totalCalls
  };
}
