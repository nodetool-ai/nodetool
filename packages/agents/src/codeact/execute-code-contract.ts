/**
 * The `execute_code` tool contract, and the one question auto mode asks about
 * a code action before running it.
 *
 * Auto mode used to mean "everything runs, no prompts": `decidePermission`
 * answers `allow` for every category, so a code action could delete a
 * workflow, publish one, or spend on media without the user seeing anything.
 * That is not what a user grants by picking Auto — they grant *not being
 * interrupted for routine work*, not a blank cheque.
 *
 * So the call carries one more option: `risk`. The model declares whether the
 * program it is about to run is `low` risk (reads, local compute, work the
 * user already asked for and can undo) or `high` (deletes, publishes,
 * third-party side effects, real spend). In auto mode a `low` action runs
 * unattended and a `high` one asks once — for the whole action, not per
 * bridged call, because the action is the unit the user is being asked about.
 * Plan and default modes are untouched: their per-call ladder in
 * `capabilities/invoke.ts` already blocks or asks.
 *
 * It fails closed. A call with no `risk`, or one carrying a value that is not
 * in the enum, is read as `high`.
 *
 * The call also carries a `description`: what the program will do, in plain
 * sentences. That is what the approval dialog asks about. The code stays
 * available behind a fold, but a user answering "do you want to do this?"
 * should not have to read JavaScript to know what they are agreeing to.
 */

import {
  parseCodeBody,
  staticImportBindings,
  type CodeBodyStatement
} from "@nodetool-ai/node-sdk/code-analysis";
import {
  sandboxCapabilityModuleName,
  SANDBOX_CAPABILITY_PACK
} from "@nodetool-ai/protocol/guest";

import type { CapabilityGate } from "../capabilities/types.js";
import {
  TOOL_PERMISSION_CATEGORIES,
  isApprovingDecision,
  recordStandingApproval,
  isPreapproved
} from "../tools/tool-permissions.js";
import { isString } from "../utils/type-guards.js";
import {
  ACTION_RISK_VALUES,
  EXECUTE_CODE_INPUT_SCHEMA,
  EXECUTE_CODE_TOOL_NAME,
  declaredActionRisk,
  executeCodeDescription,
  executeCodeMessage,
  type ActionAdmission,
  type ActionRisk
} from "./execute-code-schema.js";
import { FLOW_PACKAGE } from "./flow-package.js";

export {
  ACTION_RISK_VALUES,
  EXECUTE_CODE_INPUT_SCHEMA,
  EXECUTE_CODE_TOOL_NAME,
  declaredActionRisk,
  executeCodeDescription,
  executeCodeMessage,
  type ActionAdmission,
  type ActionRisk
};

/**
 * The risk floor the program's own imports set, read off the code rather than
 * off what the model declared about it.
 *
 * `risk: "low"` used to be admitted unread, so a program that imported
 * `run_workflow` and called itself low ran unattended in auto mode. Every
 * capability import is a static binding the mount already parses, and each
 * imported name has a permission category: a name in the `execute` or
 * `external` class — the calls that spend money or leave this account, which
 * the `risk` option itself defines as high — makes the action high risk
 * whatever the call declared. A default or namespace import of a capability
 * module reaches everything the module exports, so it takes the module's
 * highest category. The `write` class stays at the declared risk: a file the
 * user asked for is the option's own example of low, and only the model can
 * tell that write from a delete, so the declaration carries it.
 *
 * Only names the permission table knows raise the floor. A session tool
 * (`.../session`, a client `ui_*` schema) has no entry — the lookup
 * answers its fail-closed `external` for any unknown string — and it is gated
 * per call inside the action, so its import keeps the declared risk. The
 * object model (`nodetool.*`) reaches tools without an import and is not
 * read here; the per-call ladder is what governs it.
 */
/** The permission classes whose import alone makes an action high risk. */
const FLOOR_CATEGORIES: ReadonlySet<string> = new Set(["execute", "external"]);

export async function importedActionRisk(code: string): Promise<ActionRisk> {
  const parsed = parseCodeBody(code);
  if ("error" in parsed) return "low";
  return (await actionable(parsed.statements)) ? "high" : "low";
}

/**
 * Whether a capability module carries anything past read class. The registry
 * is reached lazily: importing it here statically would make this contract
 * module load every capability spec, and a host that mocks the registry (the
 * CLI's permission-gate suite) only ever needs the tool name and the
 * declared-risk path.
 */
async function moduleIsActionable(module: string): Promise<boolean> {
  const { capabilityModuleSpecTable } = await import(
    "../capabilities/registry.js"
  );
  return capabilityModuleSpecTable(module).some((spec) =>
    FLOOR_CATEGORIES.has(spec.category)
  );
}

/**
 * Whether a specifier names the flow pack. Every function it exports calls
 * `invoke_node` or `open_node_stream`, which are `execute` class, so its
 * import sets the same floor a direct import of either would.
 */
function isFlowPackSpecifier(specifier: string): boolean {
  return specifier === FLOW_PACKAGE || specifier.startsWith(`${FLOW_PACKAGE}/`);
}

async function actionable(
  statements: readonly CodeBodyStatement[]
): Promise<boolean> {
  if (
    staticImportBindings(statements).some((binding) =>
      isFlowPackSpecifier(binding.specifier)
    )
  ) {
    return true;
  }
  const bindings = staticImportBindings(statements).filter((binding) =>
    binding.specifier.startsWith(SANDBOX_CAPABILITY_PACK)
  );
  if (bindings.length > 0) {
    // Same lazy reach as `moduleIsActionable`, and for the same reason.
    const { capabilitySpec } = await import("../capabilities/registry.js");
    for (const binding of bindings) {
      for (const name of binding.named) {
        // A spec names its own class; the map covers the few Tool classes
        // without one; an unknown name (a session `ui_*` tool) stays at the
        // declared risk.
        const category =
          capabilitySpec(name)?.category ??
          TOOL_PERMISSION_CATEGORIES[name] ??
          "";
        if (FLOOR_CATEGORIES.has(category)) {
          return true;
        }
      }
    }
  }
  for (const statement of statements) {
    if (statement.type !== "ImportDeclaration") continue;
    if (!isString(statement.source.value)) continue;
    if (!statement.source.value.startsWith(SANDBOX_CAPABILITY_PACK)) continue;
    const whole = statement.specifiers.some(
      (specifier) => specifier.type !== "ImportSpecifier"
    );
    if (!whole) continue;
    const module = sandboxCapabilityModuleName(statement.source.value);
    if (module === undefined) continue;
    if (await moduleIsActionable(module)) {
      return true;
    }
  }
  return false;
}

/** The risk an action runs at: the declared value, raised by its imports. */
export async function effectiveActionRisk(
  args: Record<string, unknown> | null | undefined
): Promise<ActionRisk> {
  if (declaredActionRisk(args) === "high") return "high";
  const code = args?.["code"];
  return isString(code) ? importedActionRisk(code) : "high";
}

const ALLOWED: ActionAdmission = { allowed: true };

/**
 * Whether this code action may run, before a line of it executes.
 *
 * Only auto mode asks: without a gate (a headless step loop) or in plan /
 * default mode the per-call ladder inside the action is the gate, unchanged.
 * "Allow for this chat" and "Always allow" are keyed on `execute_code` itself,
 * so granting either once makes every later high-risk action in the thread
 * (or, for "Always allow", in every chat) run unattended — which is the user
 * saying "stop asking", the same meaning it has for any other tool.
 */
export async function admitCodeAction(
  gate: CapabilityGate | undefined,
  args: Record<string, unknown>
): Promise<ActionAdmission> {
  if (!gate || gate.mode !== "auto") return ALLOWED;
  const risk = await effectiveActionRisk(args);
  if (risk === "low") return ALLOWED;
  if (isPreapproved(gate, EXECUTE_CODE_TOOL_NAME)) return ALLOWED;

  const answer = await gate.requestApproval({
    toolName: EXECUTE_CODE_TOOL_NAME,
    category: "execute",
    args: {
      title: isString(args["title"]) ? args["title"] : "",
      risk,
      code: isString(args["code"]) ? args["code"] : ""
    },
    message: executeCodeMessage(args),
    description: executeCodeDescription(args),
    asksInAuto: true
  });

  if (!isApprovingDecision(answer)) {
    return {
      allowed: false,
      error:
        "The user declined to run this code action. Do not re-submit the " +
        "same program; explain what it would have done, or propose a " +
        "narrower action that avoids the destructive or costly part."
    };
  }
  recordStandingApproval(gate, EXECUTE_CODE_TOOL_NAME, answer);
  return ALLOWED;
}
