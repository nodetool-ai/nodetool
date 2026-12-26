/** Permission compatibility for legacy consumers that require Tool[]. */
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { TOOL_CALL_ID_FIELD } from "../tools/subtask-fields.js";
import { Tool } from "../tools/base-tool.js";
import type { PermissionGateOptions } from "../tools/tool-permissions.js";
import { capabilityFromTool } from "./adapters.js";
import { nativeCapabilityTool } from "./lazy-tool-core.js";
import { contextSecretAvailability, createCapabilityRun } from "./invoke.js";
import type { CapabilityExport, CapabilityRun } from "./types.js";

/** Preserve each native capability's injected dependencies on one belt run. */
export function capabilityRunForTools(
  tools: Tool[],
  context: ProcessingContext,
  options: {
    gate: PermissionGateOptions;
    signal?: AbortSignal;
    /** Entries that replace the same-named tool's, with their own category. */
    overrides?: readonly CapabilityExport[];
  }
): CapabilityRun {
  const capabilities = tools.map((tool) => {
    const native = nativeCapabilityTool(tool);
    if (!native) {
      return capabilityFromTool(tool);
    }
    const entry = native.capability();
    const source = native.run(context);
    const scopedByBelt = new WeakMap<CapabilityRun, CapabilityRun>();
    return {
      spec: entry.spec,
      impl: (beltRun: CapabilityRun, args: Record<string, unknown>) => {
        let scoped = scopedByBelt.get(beltRun);
        if (!scoped) {
          scoped = {
            ...source,
            gate: beltRun.gate,
            signal: beltRun.signal,
            invoke: beltRun.invoke,
            ...(beltRun.withSignal && { withSignal: beltRun.withSignal })
          };
          scopedByBelt.set(beltRun, scoped);
        }
        return entry.impl(scoped, args);
      }
    };
  });
  const { overrides = [], ...runOptions } = options;
  return createCapabilityRun({
    context,
    ...runOptions,
    capabilities: [...capabilities, ...overrides],
    availableSecrets: contextSecretAvailability(context)
  });
}

/** One cached run per context for consumers that still require Tool[]. */
export function gateLegacyTools(
  tools: Tool[],
  gate: PermissionGateOptions
): Tool[] {
  const runs = new WeakMap<ProcessingContext, CapabilityRun>();
  const runFor = (context: ProcessingContext): CapabilityRun => {
    let run = runs.get(context);
    if (!run) {
      run = capabilityRunForTools(tools, context, { gate });
      runs.set(context, run);
    }
    return run;
  };
  return tools.map((inner) => new LegacyGatedTool(inner, runFor));
}

class LegacyGatedTool extends Tool {
  constructor(
    private readonly inner: Tool,
    private readonly runFor: (context: ProcessingContext) => CapabilityRun
  ) {
    super();
    this.needsToolCallId = inner.needsToolCallId;
  }
  get name() {
    return this.inner.name;
  }
  get description() {
    return this.inner.description;
  }
  override get inputSchema() {
    return this.inner.inputSchema;
  }
  override get schema() {
    return this.inner.schema;
  }
  override readonly needsToolCallId: boolean;
  override toProviderTool() {
    return this.inner.toProviderTool();
  }
  override userMessage(args: Record<string, unknown>) {
    return this.inner.userMessage(args);
  }
  run(context: ProcessingContext): CapabilityRun {
    return this.runFor(context);
  }
  override execute(
    context: ProcessingContext,
    args: Record<string, unknown> | null | undefined,
    options: { toolCallId?: string } = {}
  ) {
    const input = { ...Tool.stripMessage(args) };
    if (this.needsToolCallId && options.toolCallId) {
      input[TOOL_CALL_ID_FIELD] = options.toolCallId;
    }
    return this.runFor(context).invoke(this.name, input);
  }
  process(context: ProcessingContext, args: Record<string, unknown>) {
    return this.runFor(context).invoke(this.name, args);
  }
}

/** The owned run behind a Tool[] compatibility belt, for migrating consumers. */
export function capabilityRunForLegacyTool(
  tool: Tool,
  context: ProcessingContext
): CapabilityRun | undefined {
  if (tool instanceof LegacyGatedTool) {
    return tool.run(context);
  }
  return nativeCapabilityTool(tool)?.run(context);
}
