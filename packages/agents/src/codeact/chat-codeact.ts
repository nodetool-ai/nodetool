/**
 * CodeAct for chat turns — the Node/server binding of `createChatCodeActSession`.
 *
 * All session logic (tool routing, per-action call limits, signature
 * disclosure, `nodetool.*` virtual modules, prompt assembly, and failure
 * observations) lives once in `chat-codeact-core.ts`. This module binds the
 * Node sandbox worker, server capability registry, sandbox package catalog,
 * and media persistence adapters.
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
import { getSandboxManifest } from "../code-gen/sandbox-manifest.js";
import { resolveRefBytes } from "../sandbox-media-ref.js";
import { inferImageMime, persistOutput } from "../tools/asset-persist.js";
import type { CapabilityRun } from "../capabilities/types.js";
import { capabilityModuleOf } from "../capabilities/metadata.js";
import { SERVER_CAPABILITY_REGISTRY } from "./capability-modules.js";
import type { Tool } from "../tools/base-tool.js";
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
import { admitCodeAction } from "./execute-code-contract.js";
import { isString } from "../utils/type-guards.js";
import {
  completedCallsNote,
  createChatCodeActSessionCore,
  type ChatCodeActCoreOptions,
  type ChatCodeActInSessionTool,
  type ChatCodeActSession,
  type ChatCodeActToolCall,
  type ExecuteCodeActionOptions
} from "./chat-codeact-core.js";

export {
  completedCallsNote,
  type ChatCodeActSession,
  type ChatCodeActToolCall,
  type ExecuteCodeActionOptions
};

export interface ChatCodeActSessionOptions extends ChatCodeActCoreOptions {
  /**
   * @deprecated Chat code never receives the ProcessingContext directly.
   * Capabilities that need it must go through the gated tool router.
   */
  context?: ProcessingContext;
  /**
   * The action's wall clock, which the host stops while a bridged call waits on
   * the user (a permission prompt).
   */
  clock?: SandboxClock;
  /**
   * Sandbox package specifiers this chat session consents to. Defaults to none.
   */
  sandboxPackages?: readonly string[];
  /**
   * Further specifiers this turn alone consents to, such as those the focused
   * document grants.
   */
  turnSandboxPackages?: readonly string[];
  /**
   * Catalog the allowed specifiers resolve through. Defaults to the process
   * catalog the host installed. Pass `null` to resolve nothing.
   */
  sandboxModuleCatalog?: SandboxModuleCatalog | null;
  /**
   * The session's capability run. With one, an action may import NodeTool's
   * own modules (`@nodetool-ai/sandbox-nodetool/<namespace>`).
   */
  capabilityRun?: CapabilityRun;
}

export function createChatCodeActSession(
  options: ChatCodeActSessionOptions
): ChatCodeActSession {
  const sandboxModuleCatalog =
    options.sandboxModuleCatalog !== undefined
      ? options.sandboxModuleCatalog
      : getProcessSandboxModuleCatalog();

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
  const sandboxPackages = [...threadPackages, ...turnPackages];
  const withGraphDsl = threadPackages.includes(GRAPH_DSL_PACKAGE);
  const withFlow = threadPackages.includes(FLOW_PACKAGE);
  const withFabric = threadPackages.includes(FABRIC_PACKAGE);

  const docsTool =
    threadPackages.length > 0 &&
    !options.tools.some((t) => t.name === SANDBOX_PACKAGE_DOCS_TOOL_NAME)
      ? sandboxPackageDocsTool(sandboxPackages, sandboxModuleCatalog)
      : null;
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

  const inSessionTools: ChatCodeActInSessionTool[] = [docsTool, listTool]
    .filter((tool): tool is Tool => tool !== null)
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      execute: (args) =>
        tool.process(options.context ?? ({} as ProcessingContext), args)
    }));

  const hasDocsTool =
    docsTool !== null ||
    options.tools.some((t) => t.name === SANDBOX_PACKAGE_DOCS_TOOL_NAME);
  const hasListTool =
    listTool !== null ||
    options.tools.some((t) => t.name === SANDBOX_PACKAGE_LIST_TOOL_NAME);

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

  return createChatCodeActSessionCore(options, {
    capabilityRun: options.capabilityRun,
    capabilityRegistry: SERVER_CAPABILITY_REGISTRY,
    resolveCapabilityModule: capabilityModuleOf,
    manifest: getSandboxManifest(),
    inSessionTools,
    packageLines: packagePromptLines(threadPackages, sandboxModuleCatalog),
    turnPackageLines: packagePromptLines(turnPackages, sandboxModuleCatalog),
    packageDocsTool: hasDocsTool,
    packageListTool: hasListTool,
    extraPromptSections: withFabric ? [FABRIC_PROMPT_SECTION] : [],
    nodetoolApiOptions: {
      graphDsl: withGraphDsl,
      nativeFlow: withFlow
    },
    admitAction: (args) => admitCodeAction(options.capabilityRun?.gate, args),
    mountPackages: (code, hostMounted) =>
      mountActionModules(
        code,
        sandboxPackages,
        sandboxModuleCatalog,
        hostMounted
      ),
    runSandbox: async (baseOptions) => {
      const sandboxOptions: RunSandboxOptions = {
        ...baseOptions,
        clock: options.clock,
        limits: { maxFetchCalls: 0 }
      };
      if (resolveMediaRef !== undefined) {
        sandboxOptions.resolveMediaRef = resolveMediaRef;
      }
      if (promoteMedia !== undefined) {
        sandboxOptions.promoteMedia = promoteMedia;
      }
      return runInSandbox(sandboxOptions);
    }
  });
}
