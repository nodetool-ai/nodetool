/**
 * The JS-script harness: the CLI host around the shared validator and the
 * sandbox.
 *
 * `runJsScriptValidate` is the cheap pre-flight — load a document, check it,
 * report. `runJsScriptRun` and `runJsScriptTest` execute the body through
 * `runCodeBody`, the same core the `run_js_script` capability and the run
 * endpoint use. `runJsScriptDebug` additionally replays a scripted session
 * against the headless `ui_jsscript_*` bridge (the one the tool-loop eval
 * drives), validates the document the session left behind, and writes a
 * self-contained bundle.
 *
 * Everything heavy is injected with a lazy default: the validator core
 * (`@nodetool-ai/execution/js-script-debug`), the sandbox runner and the bridge
 * factory (`@nodetool-ai/agents`). Tests supply their own and load neither.
 */
import type {
  JsScriptDebugReport,
  JsScriptInteractionRecord,
  JsScriptValidation
} from "@nodetool-ai/execution/js-script-debug";
import type { JsScriptBridgeFinalState } from "@nodetool-ai/agents";
import type { SandboxModuleCatalog } from "@nodetool-ai/runtime";
import type { JsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import type { MissingRuntimeDetails } from "@nodetool-ai/protocol";
import type { JsScriptInteractionStep } from "./interactions.js";
import { runInteractionSteps } from "@nodetool-ai/cli-common/interaction-script";
import { writeDebugBundle } from "@nodetool-ai/cli-common/debug-bundle";
import {
  resolveJsScriptTarget,
  type ResolvedJsScriptTarget,
  type JsScriptTargetDeps
} from "./target.js";

/** What one sandboxed run reports. Mirrors the agents `HarnessRunResult`. */
export interface JsScriptRunResult {
  ok: boolean;
  outputs?: Record<string, unknown>;
  streamed?: unknown[];
  logs: string[];
  error?: string;
  missingRuntime?: MissingRuntimeDetails;
  duration_ms: number;
}

/** One graded case, as `test_code`/`test_js_script` report it. */
export interface JsScriptCaseResult {
  name: string;
  ok: boolean;
  outputs?: Record<string, unknown>;
  streamed?: unknown[];
  logs: string[];
  error?: string;
  missingRuntime?: MissingRuntimeDetails;
  mismatches: { output: string; expected: unknown; actual: unknown }[];
}

export interface JsScriptTestReport {
  ok: boolean;
  passed: number;
  failed: number;
  results: JsScriptCaseResult[];
  missingRuntime?: MissingRuntimeDetails;
}

export interface JsScriptValidationHostOptions {
  knownSecrets?: readonly string[];
  packDtsSources?: ReadonlyMap<string, string>;
  sandboxModuleCatalog?: SandboxModuleCatalog | null;
}

/** The pieces of the shared core this host calls. */
export interface JsScriptDebugCore {
  validateJsScriptDoc: (
    raw: unknown,
    options?: JsScriptValidationHostOptions
  ) => Promise<JsScriptValidation>;
  buildJsScriptDebugReport: (input: {
    target: JsScriptDebugReport["target"];
    document: unknown;
    options?: JsScriptValidationHostOptions;
    interactions?: JsScriptInteractionRecord[];
    finalState?: unknown;
    finalDocument?: unknown;
  }) => Promise<JsScriptDebugReport>;
  renderJsScriptReportMarkdown: (report: JsScriptDebugReport) => string;
}

/** Executes a script body in the sandbox. */
export type JsScriptExecutor = (
  document: JsScriptDocument,
  inputs: Record<string, unknown>,
  inputStreams?: Record<string, unknown[]>,
  /**
   * The script's own row id, for a target loaded from the database. Seeds
   * the run's context with the same call-chain key `run_js_script` sets
   * (`JS_SCRIPT_CHAIN_KEY`, via `enterJsScript`), so a body that runs
   * another JS script sees this run in the chain the same way it would
   * through the capability path — a cycle or the depth cap is refused the
   * same way. Absent for a file target, which has no row to chain from.
   */
  scriptId?: string
) => Promise<JsScriptRunResult>;

/** The bridge surface this host drives — one tool per `ui_jsscript_*` name. */
export interface JsScriptBridgeTool {
  name: string;
  /**
   * HOLDOUT (anti-slop/no-unknown-returns): a `ui_jsscript_*` tool answers in
   * the open tool-result domain, and the bridge that implements this lives in
   * `@nodetool-ai/agents`.
   */
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface JsScriptBridge {
  tools: JsScriptBridgeTool[];
  document: () => JsScriptDocument;
  finalState: () => JsScriptBridgeFinalState;
}

export type CreateJsScriptBridge = (initial: {
  name?: string;
  document?: Partial<JsScriptDocument>;
}) => JsScriptBridge;

export interface JsScriptDebugDeps extends JsScriptTargetDeps {
  /** Defaults to `@nodetool-ai/execution/js-script-debug`. */
  core?: JsScriptDebugCore;
  /** Defaults to `runCodeBody` from `@nodetool-ai/agents`. */
  execute?: JsScriptExecutor;
  /** Defaults to `createJsScriptToolBridge` from `@nodetool-ai/agents`. */
  createBridge?: CreateJsScriptBridge;
  /** Grades saved cases; defaults to `gradeCodeCases` from `@nodetool-ai/agents`. */
  grade?: (
    document: JsScriptDocument,
    execute: JsScriptExecutor
  ) => Promise<JsScriptTestReport>;
  onLog?: (line: string) => void;
}

export interface JsScriptValidateResult {
  target: ResolvedJsScriptTarget["target"];
  validation: JsScriptValidation;
}

export interface JsScriptDebugResult {
  report: JsScriptDebugReport;
  bundleDir: string;
}

async function loadCore(): Promise<JsScriptDebugCore> {
  const core = await import("@nodetool-ai/execution/js-script-debug");
  return {
    validateJsScriptDoc: (raw, options) =>
      core.validateJsScriptDoc(raw, options),
    buildJsScriptDebugReport: (input) => core.buildJsScriptDebugReport(input),
    renderJsScriptReportMarkdown: (report) =>
      core.renderJsScriptReportMarkdown(report)
  };
}

/**
 * The default executor: one `ProcessingContext` per run, the document's own
 * packages, secrets and timeout, and the Code-node toolbelt — the same
 * envelope the `run_js_script` capability applies.
 *
 * `secretResolver` is always wired on the context so host-side toolbelt calls,
 * providers, nodes, and nested scripts can resolve credentials even when the
 * outer script declares no secrets; direct guest `getSecret()` calls remain
 * gated by `document.secrets` through `secretScope`.
 */
async function loadExecutor(): Promise<JsScriptExecutor> {
  const { runCodeBody } = await import("@nodetool-ai/agents");
  const { PERMISSION_GATE_CONTEXT_KEY, ProcessingContext, headlessGate } =
    await import("@nodetool-ai/runtime");
  const { FileStorageAdapter } = await import("@nodetool-ai/storage");
  const { getDefaultAssetsPath } = await import("@nodetool-ai/config");
  const { JS_SCRIPT_MAX_TIMEOUT_SECONDS } =
    await import("@nodetool-ai/protocol/api-schemas/js-scripts.js");

  // The toolbelt's `nodetool.*` modules read and write the database, so a
  // body that saves a timeline needs it even when it declares no secrets.
  const { getSecret } = await import("@nodetool-ai/models");
  const { setupLocalDb } = await import("@nodetool-ai/cli-local/local-db");
  await setupLocalDb({ unlockSecrets: false });
  // A body imports installed sandbox packs by name, as it does on the server.
  const { installSandboxCatalog } = await import("@nodetool-ai/cli-execution/sandbox-catalog");
  installSandboxCatalog();

  let seq = 0;
  return async (document, inputs, inputStreams, scriptId) => {
    const context = new ProcessingContext({
      jobId: `jsscript-cli-${++seq}`,
      userId: "1",
      storage: new FileStorageAdapter(getDefaultAssetsPath()),
      secretResolver: getSecret
    });
    context.set(PERMISSION_GATE_CONTEXT_KEY, headlessGate("JS script debug"));
    if (scriptId) {
      // Mirrors `enterJsScript` in the `run_js_script` capability: the same
      // chain key, so a script this run invokes sees this CLI run as part
      // of the call chain the way it would through the capability path.
      const { JS_SCRIPT_CHAIN_KEY } = await import("@nodetool-ai/agents");
      context.set(JS_SCRIPT_CHAIN_KEY, [scriptId]);
    }
    const runOptions: Parameters<typeof runCodeBody>[1] = {
      code: document.code,
      inputs,
      secrets: document.secrets,
      timeoutSeconds: Math.min(
        document.timeoutSeconds,
        JS_SCRIPT_MAX_TIMEOUT_SECONDS
      ),
      withToolbelt: true
    };
    if (inputStreams) {
      runOptions.inputStreams = inputStreams;
    }
    return runCodeBody(context, runOptions);
  };
}

async function loadGrader(): Promise<
  (
    document: JsScriptDocument,
    execute: JsScriptExecutor
  ) => Promise<JsScriptTestReport>
> {
  const { gradeCodeCases } = await import("@nodetool-ai/agents");
  return async (document, execute) => {
    const report = await gradeCodeCases(
      document.tests.map((testCase, index) => {
        type GradedFields = {
          name: string;
          inputs: NonNullable<typeof testCase.inputs>;
          inputStreams?: typeof testCase.inputStreams;
          expect?: typeof testCase.expect;
          expectedStreamed?: typeof testCase.expectedStreamed;
        };
        const graded: GradedFields = {
          name:
            testCase.name.trim() !== "" ? testCase.name : `case ${index + 1}`,
          inputs: testCase.inputs ?? {}
        };
        if (testCase.inputStreams) {
          graded.inputStreams = testCase.inputStreams;
        }
        if (testCase.expect) {
          graded.expect = testCase.expect;
        }
        if (testCase.expectedStreamed) {
          graded.expectedStreamed = testCase.expectedStreamed;
        }
        return graded;
      }),
      (testCase) =>
        execute(document, testCase.inputs, testCase.inputStreams) as ReturnType<
          Parameters<typeof gradeCodeCases>[1]
        >
    );
    return report;
  };
}

async function loadBridgeFactory(): Promise<CreateJsScriptBridge> {
  const { createJsScriptToolBridge } = await import("@nodetool-ai/agents");
  return (initial) =>
    // SAFETY: the eval-surface bridge in @nodetool-ai/agents implements this
    // exact tool list and snapshot — it is the bridge this type describes. The
    // two packages declare the script document types independently, and that
    // duplication is the only reason the structures do not line up.
    createJsScriptToolBridge(
      initial as Parameters<typeof createJsScriptToolBridge>[0]
    ) as JsScriptBridge;
}

/**
 * The document a target carries, parsed against the schema so the executor
 * gets defaults for anything the file left out. A document that does not parse
 * has already been reported by validation, so this is only reached on a sound
 * one.
 */
async function asDocument(raw: unknown): Promise<JsScriptDocument> {
  const { jsScriptDocument } =
    await import("@nodetool-ai/protocol/api-schemas/js-scripts.js");
  const parsed = jsScriptDocument.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `The document does not parse: ${parsed.error.issues
        .map(
          (issue) => `${issue.path.join(".") || "document"}: ${issue.message}`
        )
        .join("; ")}`
    );
  }
  return parsed.data;
}

async function executableDocument(
  raw: unknown,
  deps: JsScriptDebugDeps
): Promise<JsScriptDocument> {
  const document = await asDocument(raw);
  const core = deps.core ?? (await loadCore());
  const validation = await core.validateJsScriptDoc(document);
  if (!validation.ok) {
    throw new Error(
      `The script failed validation: ${validation.errors
        .map((issue) => `[${issue.code}] ${issue.message}`)
        .join("; ")}`
    );
  }
  return document;
}

async function loadValidationOptions(): Promise<{
  packDtsSources: ReadonlyMap<string, string>;
  sandboxModuleCatalog: SandboxModuleCatalog | null;
}> {
  const { discoverPackDtsSources, installSandboxCatalog } =
    await import("@nodetool-ai/cli-execution/sandbox-catalog");
  // The catalog reports an import no installed pack offers; the type check
  // leaves those to it.
  return {
    packDtsSources: discoverPackDtsSources(),
    sandboxModuleCatalog: installSandboxCatalog()
  };
}

/** Load a script and validate it — no sandbox, no bundle. */
export async function runJsScriptValidate(
  ref: string,
  deps: JsScriptDebugDeps
): Promise<JsScriptValidateResult> {
  const resolved = await resolveJsScriptTarget(ref, deps);
  const core = deps.core ?? (await loadCore());
  const validation = await core.validateJsScriptDoc(
    resolved.raw,
    await loadValidationOptions()
  );
  return { target: resolved.target, validation };
}

export interface JsScriptRunOutcome {
  target: ResolvedJsScriptTarget["target"];
  result: JsScriptRunResult;
}

/** Run a script once with the given inputs. */
export async function runJsScriptOnce(
  ref: string,
  inputs: Record<string, unknown>,
  deps: JsScriptDebugDeps,
  inputStreams?: Record<string, unknown[]>
): Promise<JsScriptRunOutcome> {
  const resolved = await resolveJsScriptTarget(ref, deps);
  const document = await executableDocument(resolved.raw, deps);
  if (inputStreams) {
    const declared = new Set(document.inputs.map((port) => port.name));
    const undeclared = Object.keys(inputStreams).filter(
      (handle) => !declared.has(handle)
    );
    if (undeclared.length > 0) {
      throw new Error(
        `--input-streams names ${undeclared.join(", ")}, which the script does ` +
          `not declare as inputs (declared: ${[...declared].join(", ") || "none"}).`
      );
    }
  }
  const execute = deps.execute ?? (await loadExecutor());
  const scriptId =
    resolved.target.kind === "id" ? resolved.target.ref : undefined;
  return {
    target: resolved.target,
    result: await execute(document, inputs, inputStreams, scriptId)
  };
}

export interface JsScriptTestOutcome {
  target: ResolvedJsScriptTarget["target"];
  report: JsScriptTestReport;
}

/** Run a script's saved cases and grade them. */
export async function runJsScriptTests(
  ref: string,
  deps: JsScriptDebugDeps
): Promise<JsScriptTestOutcome> {
  const resolved = await resolveJsScriptTarget(ref, deps);
  const document = await executableDocument(resolved.raw, deps);
  if (document.tests.length === 0) {
    throw new Error(
      `${ref} has no saved test cases; there is nothing to run. Add some to the document's \`tests\`.`
    );
  }
  const execute = deps.execute ?? (await loadExecutor());
  const scriptId =
    resolved.target.kind === "id" ? resolved.target.ref : undefined;
  const executeCase: JsScriptExecutor =
    scriptId !== undefined
      ? (doc, inputs, inputStreams, explicitScriptId) =>
          execute(doc, inputs, inputStreams, explicitScriptId ?? scriptId)
      : execute;
  const grade = deps.grade ?? (await loadGrader());
  return {
    target: resolved.target,
    report: await grade(document, executeCase)
  };
}

/**
 * Replay `--interact` against the headless bridge and write the bundle.
 *
 * A failing step is recorded and the script continues: a run that stops at the
 * first error hides every problem behind it, and the report is what the caller
 * came for.
 */
export async function runJsScriptDebug(
  ref: string,
  options: { interact?: JsScriptInteractionStep[]; outDir?: string },
  deps: JsScriptDebugDeps
): Promise<JsScriptDebugResult> {
  const resolved = await resolveJsScriptTarget(ref, deps);
  const core = deps.core ?? (await loadCore());
  const validationOptions = await loadValidationOptions();

  const steps = options.interact ?? [];
  const interactions: JsScriptInteractionRecord[] = [];
  let snapshot: unknown;
  let finalDocument: unknown;

  if (steps.length > 0) {
    const createBridge = deps.createBridge ?? (await loadBridgeFactory());
    const bridgeInit: Parameters<typeof createBridge>[0] = {
      document: await asDocument(resolved.raw)
    };
    if (resolved.target.name) {
      bridgeInit.name = resolved.target.name;
    }
    const bridge = createBridge(bridgeInit);
    interactions.push(
      ...(await runInteractionSteps(
        steps,
        bridge.tools,
        "JS script",
        deps.onLog
      ))
    );
    snapshot = bridge.finalState();
    finalDocument = bridge.document();
  }

  const reportInput: Parameters<typeof core.buildJsScriptDebugReport>[0] = {
    target: resolved.target,
    document: resolved.raw,
    options: validationOptions,
    interactions
  };
  if (snapshot !== undefined) {
    reportInput.finalState = snapshot;
  }
  if (finalDocument !== undefined) {
    reportInput.finalDocument = finalDocument;
  }
  const report = await core.buildJsScriptDebugReport(reportInput);

  const bundleDir = await writeDebugBundle({
    kind: "jsscript",
    ref,
    outDir: options.outDir,
    raw: resolved.raw,
    report,
    reportMarkdown: core.renderJsScriptReportMarkdown(report),
  });

  return { report, bundleDir };
}
