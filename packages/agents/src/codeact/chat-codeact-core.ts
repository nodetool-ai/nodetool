/**
 * Guest-safe core implementation of `createChatCodeActSession`.
 *
 * Holds the single shared implementation of CodeAct chat sessions: tool
 * routing, per-action tool-call budgets, signature disclosure, `nodetool.*`
 * virtual modules, capability grafting, prompt assembly, and failure
 * observations.
 *
 * Both the Node/server entry (`chat-codeact.ts`) and the guest entry
 * (`@nodetool-ai/agents/guest`) delegate to this module, injecting their
 * sandbox runner, capability registry, and package-mounting adapters.
 */

import {
  SANDBOX_CAPABILITY_PACK,
  sandboxCapabilityModuleName,
  sandboxCapabilitySpecifier,
  type SandboxModuleResolution
} from "@nodetool-ai/protocol/guest";
import {
  dynamicModuleAccess,
  parseCodeBody,
  staticImportSpecifiers
} from "@nodetool-ai/node-sdk/code-analysis";
import type { CapabilityGate, CapabilityRun } from "../capabilities/types.js";
import type { SandboxManifest } from "../code-gen/sandbox-manifest.js";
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
  type CapabilityRegistryAdapter,
  type MountCapabilityModulesOptions
} from "./capability-modules-core.js";
import {
  CODEACT_DEFER_THRESHOLD,
  CODEACT_RESIDENT_TOOL_NAMES,
  DEFAULT_CODEACT_ACTION_TIMEOUT_MS
} from "./codeact-constants.js";
import { actionTimeoutMs } from "./context-control-core.js";
import {
  EXECUTE_CODE_INPUT_SCHEMA,
  EXECUTE_CODE_TOOL_NAME,
  declaredActionRisk,
  executeCodeDescription,
  executeCodeMessage,
  type ActionAdmission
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

export interface ChatCodeActToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Effective abort signal for the enclosing `execute_code` action, if any. */
  signal?: AbortSignal;
}

export interface ExecuteCodeActionOptions {
  /** Per-call abort signal (e.g. MCP request cancellation / disconnect). */
  signal?: AbortSignal;
}

export interface ChatCodeActSandboxOptions {
  code: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  limits?: { maxFetchCalls?: number };
  modules?: SandboxModuleResolution;
  capabilities?: MinimalCapabilityMount;
  globals?: Record<string, unknown>;
}

export interface ChatCodeActSandboxResult {
  success: boolean;
  result?: unknown;
  error?: string;
  stack?: string;
  logs?: string[];
}

export type ChatCodeActRunSandbox = (
  options: ChatCodeActSandboxOptions
) => Promise<ChatCodeActSandboxResult>;

export type ChatCodeActPackageMount =
  | {
      ok: true;
      modules?: SandboxModuleResolution;
      typeWarnings?: string;
    }
  | { ok: false; error: string };

export interface ChatCodeActInSessionTool extends ToolSignatureSource {
  execute(args: Record<string, unknown>): Promise<unknown>;
}

export interface ChatCodeActCoreOptions {
  /** False only when the host already includes the shared product knowledge. */
  includeProductKnowledge?: boolean;
  /** The chat toolbelt as schemas (server + client tools alike). */
  tools: ToolSignatureSource[];
  /** Router for every bridged tool call invoked from sandboxed code. */
  executeTool: (call: ChatCodeActToolCall) => Promise<unknown>;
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

export interface ChatCodeActRuntimeAdapter {
  /** Sandbox executor (Node QuickJS worker or native host sandbox bridge). */
  runSandbox: ChatCodeActRunSandbox;
  /** Optional capability run for first-party `@nodetool-ai/sandbox-nodetool/*` modules. */
  capabilityRun?: CapabilityRun;
  /** Optional capability registry adapter bound to the host runtime. */
  capabilityRegistry?: CapabilityRegistryAdapter;
  /** Optional resolver mapping a tool name to its owning capability module. */
  resolveCapabilityModule?: (name: string) => string | undefined;
  /** Optional sandbox manifest describing available host globals for prompts. */
  manifest?: SandboxManifest;
  /** Tools answered directly in-session without hitting `executeTool`. */
  inSessionTools?: readonly ChatCodeActInSessionTool[];
  /** Allowed sandbox package summary lines for the system prompt. */
  packageLines?: readonly string[];
  /** Allowed turn-only sandbox package summary lines for the turn prompt. */
  turnPackageLines?: readonly string[];
  /** Whether the prompt should advertise the package docs tool. */
  packageDocsTool?: boolean;
  /** Whether the prompt should advertise the package list tool. */
  packageListTool?: boolean;
  /** Extra prompt sections appended after the `nodetool.*` API section. */
  extraPromptSections?: readonly string[];
  /** Feature flags for the `nodetool.*` API prompt section. */
  nodetoolApiOptions?: { graphDsl?: boolean; nativeFlow?: boolean };
  /** Optional pre-execution admission check (e.g. Auto mode approval). */
  admitAction?: (args: Record<string, unknown>) => Promise<ActionAdmission>;
  /** Optional package mount/import validator; defaults to denying unmounted imports. */
  mountPackages?: (
    code: string,
    hostMounted: ReadonlySet<string>
  ) => ChatCodeActPackageMount;
}

export interface GuestChatCodeActSessionOptions extends ChatCodeActCoreOptions {
  /** Host-supplied sandbox runner (e.g. QuickJS host sandbox bridge). */
  runSandbox: ChatCodeActRunSandbox;
  /** Optional capability run when the host serves platform capability modules. */
  capabilityRun?: CapabilityRun;
  /** Optional capability registry adapter when the host serves platform capability modules. */
  capabilityRegistry?: CapabilityRegistryAdapter;
  /** Optional resolver mapping a tool name to its owning capability module. */
  resolveCapabilityModule?: (name: string) => string | undefined;
  /** Optional pre-execution admission check. */
  admitAction?: (args: Record<string, unknown>) => Promise<ActionAdmission>;
  /** Optional package mount/import validator. */
  mountPackages?: (
    code: string,
    hostMounted: ReadonlySet<string>
  ) => ChatCodeActPackageMount;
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
   * What only this turn adds: the signatures of `turnToolNames` and the lines
   * of turn-only packages. Empty when there is none.
   */
  turnPromptSection: string;
  /** Run one code action; returns the observation envelope as JSON text. */
  executeAction(
    args: Record<string, unknown>,
    callOptions?: ExecuteCodeActionOptions
  ): Promise<string>;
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
 * One line naming a value's shape: `object {assets: array(3), next: null}`.
 * Values one level down are named by type only.
 */
export function describeResultShape(value: unknown): string {
  const kind = (v: unknown): string => {
    if (v === null) return "null";
    if (Array.isArray(v)) return `array(${v.length})`;
    return typeof v === "object" ? "object" : typeof v;
  };
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return kind(value);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const shown = entries
    .slice(0, 8)
    .map(([key, v]) => `${key}: ${kind(v)}`)
    .join(", ");
  return `object {${shown}${entries.length > 8 ? ", …" : ""}}`;
}

const RESULT_SHAPE_ERROR =
  /not a function|cannot read propert|is not iterable|undefined is not an object|of undefined|not an array/i;

/**
 * A type error after tool calls usually means the code assumed the wrong
 * result shape, such as calling `.map` on `{ assets, next }`. Name the shape
 * each call actually returned, so the retry reads the right field.
 */
export function resultShapesNote(
  error: string | undefined,
  shapes: ReadonlyMap<string, string>
): string | null {
  if (shapes.size === 0 || error === undefined) return null;
  if (!RESULT_SHAPE_ERROR.test(error)) return null;
  const list = [...shapes.entries()]
    .map(([name, shape]) => `${name} → ${shape}`)
    .join("; ");
  return `Result shapes in this action: ${list}. Use the field that holds the data.`;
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

/** Default package mount for sessions with no sandbox package allowlist. */
function defaultMountPackages(
  code: string,
  mountedCapabilities: ReadonlySet<string>
): ChatCodeActPackageMount {
  const parsed = parseCodeBody(code);
  if ("error" in parsed) return { ok: true };
  const dynamic = dynamicModuleAccess(parsed.statements);
  if (dynamic.require || dynamic.dynamicImport) {
    const used = [
      ...(dynamic.dynamicImport ? ["import()"] : []),
      ...(dynamic.require ? ["require()"] : [])
    ]
      .map((name) => `\`${name}\``)
      .join(" and ");
    return {
      ok: false,
      error:
        `The action uses ${used}, which the sandbox does not support — the ` +
        "loader denies every dynamic resolution. Import the module with a " +
        "static `import` at the top of the action instead."
    };
  }
  const specifiers = [...new Set(staticImportSpecifiers(parsed.statements))];
  for (const specifier of specifiers) {
    if (mountedCapabilities.has(specifier)) continue;
    return {
      ok: false,
      error:
        `Sandbox package "${specifier}" is not available in this session. ` +
        "No sandbox packages are granted here."
    };
  }
  return { ok: true };
}

const ACTION_ALLOWED: ActionAdmission = { allowed: true };

/**
 * Guest-safe fallback action admission when a gated `capabilityRun` is
 * supplied without a host-bound `admitAction` callback.
 *
 * Mirrors `admitCodeAction` in `execute-code-contract.ts` without importing
 * the server capability registry: in `auto` mode, a `high` (or unlabeled)
 * action asks once before running, and a `low` action that imports a registry
 * capability module fails closed to `high` because the guest core has no
 * per-capability permission category table.
 */
async function defaultAdmitCodeAction(
  gate: CapabilityGate | undefined,
  args: Record<string, unknown>,
  capabilityRegistry: CapabilityRegistryAdapter | undefined
): Promise<ActionAdmission> {
  if (!gate || gate.mode !== "auto") return ACTION_ALLOWED;

  let risk = declaredActionRisk(args);
  if (risk === "low") {
    const code = args["code"];
    if (!isString(code)) {
      risk = "high";
    } else if (capabilityRegistry !== undefined) {
      const parsed = parseCodeBody(code);
      if (!("error" in parsed)) {
        const registryModules = new Set(capabilityRegistry.listModules());
        const importsRegistryModule = staticImportSpecifiers(
          parsed.statements
        ).some((specifier) => {
          if (!specifier.startsWith(SANDBOX_CAPABILITY_PACK)) return false;
          const moduleName = sandboxCapabilityModuleName(specifier);
          return moduleName !== undefined && registryModules.has(moduleName);
        });
        if (importsRegistryModule) risk = "high";
      }
    }
  }

  if (risk === "low") return ACTION_ALLOWED;
  if (
    gate.sessionAllow.has(EXECUTE_CODE_TOOL_NAME) ||
    gate.alwaysAllow?.has(EXECUTE_CODE_TOOL_NAME) === true
  ) {
    return ACTION_ALLOWED;
  }

  const answer = await gate.requestApproval({
    toolName: EXECUTE_CODE_TOOL_NAME,
    category: "execute",
    args: {
      title: isString(args["title"]) ? args["title"] : "",
      risk,
      code: isString(args["code"]) ? args["code"] : ""
    },
    message: executeCodeMessage(args),
    description: executeCodeDescription(args)
  });

  const approved =
    answer === "allow" ||
    answer === "allow_for_chat" ||
    answer === "allow_always";
  if (!approved) {
    return {
      allowed: false,
      error:
        "The user declined to run this code action. Do not re-submit the " +
        "same program; explain what it would have done, or propose a " +
        "narrower action that avoids the destructive or costly part."
    };
  }
  if (answer === "allow_for_chat" || answer === "allow_always") {
    gate.sessionAllow.add(EXECUTE_CODE_TOOL_NAME);
  }
  return ACTION_ALLOWED;
}

/**
 * Shared guest-safe CodeAct chat session implementation.
 */
export function createChatCodeActSessionCore(
  options: ChatCodeActCoreOptions,
  adapter: ChatCodeActRuntimeAdapter
): ChatCodeActSession {
  const inSession = new Map<string, ChatCodeActInSessionTool>();
  for (const tool of adapter.inSessionTools ?? []) {
    inSession.set(tool.name, tool);
  }
  const belt: ToolSignatureSource[] = [...options.tools, ...inSession.values()];
  const toolNames = belt.map((t) => t.name);
  const byName = new Map(belt.map((t) => [t.name, t]));

  const resolveCapabilityModule =
    adapter.resolveCapabilityModule ??
    (adapter.capabilityRun !== undefined &&
    adapter.capabilityRegistry !== undefined
      ? (name: string) => adapter.capabilityRegistry?.moduleOf(name)
      : undefined);

  const moduleOfTool = (name: string): string =>
    resolveCapabilityModule?.(name) ?? graftedModuleFor(name);

  // What this session's belt makes importable, and from where.
  const graftedSpecifiers = new Map<string, string>();
  /** Belt name → namespace, for the guest's retired-`tools` thrower. */
  const graftedModules: Record<string, string> = {};
  const graftExports = new Map<string, string[]>();
  for (const tool of belt) {
    const module = moduleOfTool(tool.name);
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

  const reserveToolCallSlot = (action: { calls: number }): string | null => {
    if (action.calls >= maxCallsPerAction) {
      return (
        `Tool-call budget for this action exhausted (max ${maxCallsPerAction} ` +
        `calls). Return an intermediate result and continue in the next action.`
      );
    }
    action.calls++;
    totalCalls++;
    return null;
  };

  // Each action counts its own calls and discloses each tool's signature on
  // its own so concurrent actions cannot lift each other's budget.
  const callToolFor =
    (
      action: {
        calls: number;
        disclosure: SignatureDisclosure;
        completed: string[];
        shapes: Map<string, string>;
      },
      actionSignal?: AbortSignal
    ): CallTool =>
    async (name, argsJson) => {
      try {
        if (!isString(name) || !byName.has(name)) {
          return {
            ok: false,
            error: `Unknown tool "${String(name)}". Use nodetool.searchTools() to discover tools.`
          };
        }
        const budgetError = reserveToolCallSlot(action);
        if (budgetError !== null) {
          return {
            ok: false,
            error: budgetError
          };
        }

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
            ? await own.execute(args)
            : await options.executeTool({
                id: `codeact_${toolCallIdPrefix}_${totalCalls}`,
                name,
                args,
                ...(actionSignal !== undefined && { signal: actionSignal })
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
        action.shapes.set(name, describeResultShape(value));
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
            moduleOfTool(entry.name),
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
        graphDsl: adapter.nodetoolApiOptions?.graphDsl ?? false,
        nativeFlow: adapter.nodetoolApiOptions?.nativeFlow ?? false
      })
    : "";
  const extraSections: string[] = [];
  if (nodetoolApiSection) extraSections.push(nodetoolApiSection);
  for (const section of adapter.extraPromptSections ?? []) {
    if (section) extraSections.push(section);
  }

  const systemPromptSection = buildCodeActSystemPromptCore({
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
    packageLines: adapter.packageLines ?? [],
    packageDocsTool: adapter.packageDocsTool ?? false,
    packageListTool: adapter.packageListTool ?? false,
    manifest: adapter.manifest,
    resolveCapabilityModule
  });

  const turnPromptSection = buildCodeActTurnSectionCore({
    tools: turnTools,
    graftedSpecifiers,
    packageLines: adapter.turnPackageLines ?? [],
    namespaceEntry:
      withNodetoolApi && options.turnNamespace
        ? renderNodetoolNamespaceLine(options.turnNamespace, toolNames)
        : "",
    resolveCapabilityModule
  });

  const preludeParts = [CODEACT_PRELUDE];
  if (withGraphModel) preludeParts.push(GRAPH_MODEL_PRELUDE);
  const prelude = preludeParts.join("\n");

  const mountPackages = adapter.mountPackages ?? defaultMountPackages;
  const admitAction =
    adapter.admitAction ??
    (adapter.capabilityRun?.gate !== undefined
      ? (args: Record<string, unknown>) =>
          defaultAdmitCodeAction(
            adapter.capabilityRun?.gate,
            args,
            adapter.capabilityRegistry
          )
      : undefined);

  const combineSignals = (
    a?: AbortSignal,
    b?: AbortSignal
  ): { signal?: AbortSignal; cleanup: () => void } => {
    if (!a) return { signal: b, cleanup: () => {} };
    if (!b || a === b) return { signal: a, cleanup: () => {} };
    const abortSignalCtor = globalThis.AbortSignal as
      | (typeof AbortSignal & { any?: (signals: AbortSignal[]) => AbortSignal })
      | undefined;
    if (typeof abortSignalCtor?.any === "function") {
      return { signal: abortSignalCtor.any([a, b]), cleanup: () => {} };
    }
    const controller = new AbortController();
    const forward = () => {
      if (!controller.signal.aborted) controller.abort();
    };
    if (a.aborted || b.aborted) {
      controller.abort();
      return { signal: controller.signal, cleanup: () => {} };
    }
    a.addEventListener("abort", forward, { once: true });
    b.addEventListener("abort", forward, { once: true });
    return {
      signal: controller.signal,
      cleanup: () => {
        a.removeEventListener("abort", forward);
        b.removeEventListener("abort", forward);
      }
    };
  };

  const executeAction = async (
    args: Record<string, unknown>,
    callOptions?: ExecuteCodeActionOptions
  ): Promise<string> => {
    const code = isString(args?.["code"]) ? args["code"] : "";
    if (!code.trim()) {
      return JSON.stringify({
        ok: false,
        error: "execute_code: `code` must be a non-empty string",
        toolCalls: 0
      } satisfies ActionObservation);
    }

    if (admitAction) {
      const admission = await admitAction(args);
      if (!admission.allowed) {
        return JSON.stringify({
          ok: false,
          error: admission.error,
          toolCalls: 0
        } satisfies ActionObservation);
      }
    }

    const { signal: effectiveSignal, cleanup: cleanupSignal } = combineSignals(
      options.signal,
      callOptions?.signal
    );

    try {
      const action = {
        calls: 0,
        disclosure: createSignatureDisclosure(),
        completed: [] as string[],
        shapes: new Map<string, string>()
      };
      const callTool = callToolFor(action, effectiveSignal);
      const sessionModules = sessionModulesFor(callTool);
      const mountOptions: MountCapabilityModulesOptions = {
        disclosure: action.disclosure,
        onCallCompleted: (name, result) => {
          action.completed.push(name);
          action.shapes.set(name, describeResultShape(result));
        }
      };
      if (effectiveSignal !== undefined) mountOptions.signal = effectiveSignal;
      if (sessionModules.length > 0) mountOptions.session = sessionModules;

      const baseRegistry = adapter.capabilityRegistry;
      const budgetedRegistry: CapabilityRegistryAdapter | undefined =
        baseRegistry === undefined
          ? undefined
          : {
              listModules: () => baseRegistry.listModules(),
              moduleOf: (name) => baseRegistry.moduleOf(name),
              moduleSpecs: (modules) => baseRegistry.moduleSpecs(modules),
              createDispatcher: (run, modules, dispatcherOptions) => {
                const inner = baseRegistry.createDispatcher(
                  run,
                  modules,
                  dispatcherOptions
                );
                return {
                  call: async (moduleKey, exportName, callArgs) => {
                    const budgetError = reserveToolCallSlot(action);
                    if (budgetError !== null) {
                      throw new Error(budgetError);
                    }
                    const firstArg = callArgs[0];
                    options.onToolCall?.({
                      name: exportName,
                      args: isRecord(firstArg)
                        ? (firstArg as Record<string, unknown>)
                        : {}
                    });
                    return inner.call(moduleKey, exportName, callArgs);
                  }
                };
              }
            };

      const actionCapabilityRun =
        effectiveSignal !== undefined && adapter.capabilityRun?.withSignal
          ? adapter.capabilityRun.withSignal(effectiveSignal)
          : adapter.capabilityRun;

      const platform = await mountCapabilityModulesCore(
        code,
        actionCapabilityRun,
        mountOptions,
        budgetedRegistry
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

      const mount = mountPackages(
        code,
        new Set(platform.mount?.facades.keys() ?? [])
      );
      if (!mount.ok) {
        return JSON.stringify({
          ok: false,
          error: mount.error,
          toolCalls: 0
        } satisfies ActionObservation);
      }

      const effectivePrelude = `${preparedApi.imports}${prelude}`;
      const mergedCapabilities = mergeCapabilityFacades(
        platform.mount,
        preparedApi.facades
      );

      const outcome = await adapter.runSandbox({
        code: `${effectivePrelude}\n${code}`,
        timeoutMs: actionTimeoutMs(
          args,
          options.actionTimeoutMs ?? DEFAULT_CODEACT_ACTION_TIMEOUT_MS
        ),
        signal: effectiveSignal,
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
      });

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
        const shapes = resultShapesNote(outcome.error, action.shapes);
        if (shapes !== null) {
          observation.error = `${observation.error ?? ""}\n${shapes}`;
        }
      }
      if (outcome.logs && outcome.logs.length > 0) {
        observation.logs = outcome.logs;
      }
      return truncateToolResult(JSON.stringify(observation));
    } finally {
      cleanupSignal();
    }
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

/**
 * Guest-safe `createChatCodeActSession` entry point accepting injected sandbox
 * and optional capability adapters.
 */
export function createGuestChatCodeActSession(
  options: GuestChatCodeActSessionOptions
): ChatCodeActSession {
  return createChatCodeActSessionCore(options, {
    runSandbox: options.runSandbox,
    capabilityRun: options.capabilityRun,
    capabilityRegistry: options.capabilityRegistry,
    resolveCapabilityModule: options.resolveCapabilityModule,
    admitAction: options.admitAction,
    mountPackages: options.mountPackages
  });
}
