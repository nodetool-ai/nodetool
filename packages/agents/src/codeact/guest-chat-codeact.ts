/**
 * Guest-safe CodeAct chat session (`@nodetool-ai/agents/guest`).
 *
 * Runs the same CodeAct action contract, session capability grafting,
 * `nodetool.*` virtual module preparation, tool search, and failure
 * diagnostics as `chat-codeact.ts`, but delegates execution to a
 * caller-provided `runSandbox` callback and loads no Node sandbox worker,
 * server capability registry, media persistence, or pack catalog.
 */

import { sandboxCapabilitySpecifier } from "@nodetool-ai/protocol/guest";
import {
  dynamicModuleAccess,
  parseCodeBody,
  staticImportSpecifiers
} from "@nodetool-ai/node-sdk/code-analysis";
import { truncateToolResult } from "../constants.js";
import { dslSourceLineGlobals } from "../graph-dsl-source-lines.js";
import { stripImagePayload } from "../tools/image-injection.js";
import { searchTools } from "../tools/tool-search.js";
import {
  isFiniteNumber,
  isNonEmptyString,
  isObjectLike,
  isRecord,
  isString
} from "../utils/type-guards.js";
import { actionLineOffset, annotateFailure } from "./action-diagnostics.js";
import {
  graftedModuleFor,
  mountCapabilityModulesCore,
  type MountCapabilityModulesOptions
} from "./capability-modules-core.js";
import {
  CODEACT_DEFER_THRESHOLD,
  CODEACT_RESIDENT_TOOL_NAMES,
  DEFAULT_CODEACT_ACTION_TIMEOUT_MS
} from "./codeact-constants.js";
import {
  EXECUTE_CODE_INPUT_SCHEMA,
  EXECUTE_CODE_TOOL_NAME
} from "./execute-code-schema.js";
import {
  GRAPH_MODEL_PRELUDE,
  GRAPH_MODEL_TOOL_NAMES,
  hasGraphModelTools
} from "./graph-model.js";
import {
  buildNodetoolApiPromptSection,
  hasNodetoolApiTools,
  nodetoolApiCoveredToolNames,
  renderNodetoolNamespaceLine
} from "./nodetool-api.js";
import {
  mergeCapabilityFacades,
  prepareNodetoolModules,
  type MinimalCapabilityMount
} from "./nodetool-api-modules.js";
import {
  buildCodeActSystemPromptCore,
  buildCodeActTurnSectionCore
} from "./prompt-core.js";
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
} from "./tool-api-core.js";

export interface GuestChatCodeActToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface GuestSandboxOptions {
  code: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  limits?: { maxFetchCalls?: number };
  capabilities?: MinimalCapabilityMount;
  globals?: Record<string, unknown>;
}

export interface GuestSandboxResult {
  success: boolean;
  result?: unknown;
  error?: string;
  stack?: string;
  logs?: string[];
}

export type GuestRunSandbox = (
  options: GuestSandboxOptions
) => Promise<GuestSandboxResult>;

export interface GuestChatCodeActSessionOptions {
  /** False only when the host already includes the shared product knowledge. */
  includeProductKnowledge?: boolean;
  /** The chat toolbelt as schemas. */
  tools: ToolSignatureSource[];
  /** Router for every bridged tool call invoked from sandboxed code. */
  executeTool: (call: GuestChatCodeActToolCall) => Promise<unknown>;
  /** Host-supplied sandbox runner (e.g. QuickJS host sandbox bridge). */
  runSandbox: GuestRunSandbox;
  signal?: AbortSignal;
  /** Wall-clock limit per code action. Defaults to {@link DEFAULT_CODEACT_ACTION_TIMEOUT_MS}. */
  actionTimeoutMs?: number;
  /** Tool calls one action may consume. Default 50. */
  maxToolCallsPerAction?: number;
  /** Tools documented in full; defaults to {@link CODEACT_RESIDENT_TOOL_NAMES}. */
  residentToolNames?: Iterable<string>;
  /** Tools documented in full for this turn only. */
  turnToolNames?: Iterable<string>;
  /** Focused document `nodetool.*` namespace. */
  turnNamespace?: string;
  /** Tools the caller also offers as ordinary provider tools. */
  directToolNames?: Iterable<string>;
  /** Observability hook — fires before each bridged tool executes. */
  onToolCall?: (record: {
    name: string;
    args: Record<string, unknown>;
  }) => void;
}

export interface GuestChatCodeActSession {
  providerTool: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  };
  systemPromptSection: string;
  turnPromptSection: string;
  executeAction(args: Record<string, unknown>): Promise<string>;
  toolCallCount(): number;
}

type CallTool = (
  name: unknown,
  argsJson: unknown
) => Promise<{ ok: true; result: unknown } | { ok: false; error: string }>;

interface ActionObservation {
  ok: boolean;
  result?: unknown;
  error?: string;
  stack?: string;
  logs?: string[];
  toolCalls: number;
}

function completedCallsNote(completed: readonly string[]): string | null {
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

/** Reject static or dynamic package imports that are not mounted as capabilities. */
function checkGuestImports(
  code: string,
  mountedCapabilities: ReadonlySet<string>
): string | null {
  const parsed = parseCodeBody(code);
  if ("error" in parsed) return null;
  const dynamic = dynamicModuleAccess(parsed.statements);
  if (dynamic.require || dynamic.dynamicImport) {
    const used = [
      ...(dynamic.dynamicImport ? ["import()"] : []),
      ...(dynamic.require ? ["require()"] : [])
    ]
      .map((name) => `\`${name}\``)
      .join(" and ");
    return (
      `The action uses ${used}, which the sandbox does not support — the ` +
      "loader denies every dynamic resolution. Import the module with a " +
      "static `import` at the top of the action instead."
    );
  }
  const specifiers = [...new Set(staticImportSpecifiers(parsed.statements))];
  for (const specifier of specifiers) {
    if (mountedCapabilities.has(specifier)) continue;
    return (
      `Sandbox package "${specifier}" is not available in this session. ` +
      "No sandbox packages are granted here."
    );
  }
  return null;
}

export function createGuestChatCodeActSession(
  options: GuestChatCodeActSessionOptions
): GuestChatCodeActSession {
  const belt: ToolSignatureSource[] = [...options.tools];
  const toolNames = belt.map((t) => t.name);
  const byName = new Map(belt.map((t) => [t.name, t]));

  const graftedSpecifiers = new Map<string, string>();
  const graftedModules: Record<string, string> = {};
  const graftExports = new Map<string, string[]>();
  for (const tool of belt) {
    const module = graftedModuleFor(tool.name);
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
  const graphQueues: Record<string, unknown> = {};
  let totalCalls = 0;

  const callToolFor =
    (action: {
      calls: number;
      disclosure: SignatureDisclosure;
      completed: string[];
    }): CallTool =>
    async (name, argsJson) => {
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
        const raw = await options.executeTool({
          id: `codeact_${toolCallIdPrefix}_${totalCalls}`,
          name,
          args
        });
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
            graftedModuleFor(entry.name),
            detail
          )
      );
      return { ok: true, result: hits };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  };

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
  for (const name of options.directToolNames ?? []) covered.add(name);
  const catalogTools = belt.filter((t) => !covered.has(t.name));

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
        graphDsl: false,
        nativeFlow: false
      })
    : "";
  const extraSections: string[] = [];
  if (nodetoolApiSection) extraSections.push(nodetoolApiSection);

  const systemPromptSection = buildCodeActSystemPromptCore({
    includeProductKnowledge: options.includeProductKnowledge ?? true,
    tools: resident,
    deferredTools: deferred,
    graftedSpecifiers,
    variant: "chat",
    directToolNames: options.directToolNames
      ? [...options.directToolNames]
      : undefined,
    extraSections,
    packageLines: [],
    packageDocsTool: false,
    packageListTool: false
  });

  const turnPromptSection = buildCodeActTurnSectionCore({
    tools: turnTools,
    graftedSpecifiers,
    packageLines: [],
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

    const platform = await mountCapabilityModulesCore(
      code,
      undefined,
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

    const importRefusal = checkGuestImports(
      code,
      new Set(platform.mount?.facades.keys() ?? [])
    );
    if (importRefusal !== null) {
      return JSON.stringify({
        ok: false,
        error: importRefusal,
        toolCalls: 0
      } satisfies ActionObservation);
    }

    const effectivePrelude = `${preparedApi.imports}${prelude}`;
    const mergedCapabilities = mergeCapabilityFacades(
      platform.mount,
      preparedApi.facades
    );

    const outcome = await options.runSandbox({
      code: `${effectivePrelude}\n${code}`,
      timeoutMs: options.actionTimeoutMs ?? DEFAULT_CODEACT_ACTION_TIMEOUT_MS,
      signal: options.signal,
      limits: { maxFetchCalls: 0 },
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
    });

    const observation: ActionObservation = {
      ok: outcome.success,
      toolCalls: action.calls
    };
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
