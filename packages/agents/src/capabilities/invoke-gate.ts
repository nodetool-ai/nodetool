/**
 * The gated half of capability invocation: argument validation, the one
 * permission ladder and the security monitor, with no tracing and no registry.
 *
 * `invokeCapability` (`invoke.ts`) wraps this in the `capability.call` span.
 * A host that bundles a few capabilities, such as the provider sidecar of the
 * native apps (`provider-tools.ts`), calls {@link invokeGated} directly, so it
 * runs the same checks without loading every capability module the registry
 * can reach.
 */

import { missingPackDetailsOf } from "@nodetool-ai/protocol";
import { Tool } from "../tools/base-tool.js";
import {
  decidePermission,
  isApprovingDecision,
  recordStandingApproval,
  isPreapproved,
  type ApprovalRequest,
  type PermissionCategory
} from "../tools/tool-permissions.js";
import { validateCapabilityArgs, withSnakeCaseAliases } from "./args.js";
import type {
  CapabilityExport,
  CapabilityGate,
  CapabilityRun,
  CapabilitySpec
} from "./types.js";

/**
 * Run one call of `entry` through the ladder. A missing runtime pack answers
 * its install details instead of throwing.
 */
export async function invokeGated(
  run: CapabilityRun,
  entry: CapabilityExport,
  rawArgs: Record<string, unknown>
): Promise<unknown> {
  try {
    return await invokeCapabilityImpl(run, entry, rawArgs);
  } catch (error) {
    const missing = missingPackDetailsOf(error);
    if (missing) {
      return missing;
    }
    throw error;
  }
}

/**
 * A host round trip the guest's budget must not pay for. An approval prompt is
 * the user's wait, and a monitor consult is another model's; charged to the
 * action's wall clock either one kills the very program that asked, and the
 * answer then resolves nothing. Without a clock this is a plain call.
 */
async function offTheClock<T>(
  gate: CapabilityGate,
  work: () => Promise<T>
): Promise<T> {
  const resume = gate.clock?.suspend();
  try {
    return await work();
  } finally {
    resume?.();
  }
}

/**
 * Whether this call of `spec` must ask the user even in `auto` mode and
 * despite a standing approval (see `CapabilitySpec.alwaysAsk`).
 */
export function capabilityAlwaysAsks(
  spec: CapabilitySpec,
  args: Record<string, unknown>
): boolean {
  return typeof spec.alwaysAsk === "function"
    ? spec.alwaysAsk(args)
    : spec.alwaysAsk === true;
}

async function invokeCapabilityImpl(
  run: CapabilityRun,
  entry: CapabilityExport,
  rawArgs: Record<string, unknown>
): Promise<unknown> {
  run.signal?.throwIfAborted();
  const { spec, impl } = entry;
  const checked = validateCapabilityArgs(spec, withSnakeCaseAliases(rawArgs));
  if (!checked.ok) return checked.error;
  const args = checked.args;
  const category = spec.category;
  const decision = decidePermission(run.gate.mode, category);
  const alwaysAsk = capabilityAlwaysAsks(spec, args);

  // Read-class capabilities go straight to the implementation, so the "never
  // consulted by the monitor" invariant holds by construction.
  if (category === "read" && !alwaysAsk) {
    return impl(run, args);
  }

  if (decision === "block") {
    return {
      error: "blocked_in_plan_mode",
      message:
        `Cannot run \`${spec.name}\` in plan mode — only read-only ` +
        `tools are allowed. Produce a concrete plan instead and let the ` +
        `user switch out of plan mode to execute it.`
    };
  }

  if (!alwaysAsk && decision === "allow") {
    return runImpl(run, entry, args, category);
  }

  // decision === "ask", or spec.alwaysAsk demands explicit confirmation every time
  const ruleKey = spec.ruleKey?.(args) ?? spec.name;
  if (!alwaysAsk && isPreapproved(run.gate, ruleKey)) {
    return runImpl(run, entry, args, category);
  }

  const request: ApprovalRequest = {
    toolName: spec.name,
    category,
    args: Tool.stripMessage(args),
    message: resolveCapabilityMessage(spec, {
      ...args,
      _message: rawArgs["_message"]
    })
  };
  // Only a capability that narrows the key sends one, so every other request
  // stays identical to the Tool path's.
  if (spec.ruleKey) request.ruleKey = ruleKey;
  if (alwaysAsk) request.asksInAuto = true;
  const answer = await offTheClock(run.gate, () =>
    run.gate.requestApproval(request)
  );

  if (!isApprovingDecision(answer)) {
    return {
      error: "permission_denied",
      message:
        `The user declined to run \`${spec.name}\`. Do not retry the ` +
        `same call; explain what you wanted to do or propose an alternative.`
    };
  }

  if (!alwaysAsk) {
    recordStandingApproval(run.gate, ruleKey, answer);
  }

  return runImpl(run, entry, args, category);
}

/**
 * The execution chokepoint for actionable (non-read) calls: the security
 * monitor is consulted here, after the mode/approval logic already said "run",
 * and a `block` verdict stops execution with a structured error mirroring the
 * block/deny paths above.
 */
async function runImpl(
  run: CapabilityRun,
  entry: CapabilityExport,
  args: Record<string, unknown>,
  category: PermissionCategory
): Promise<unknown> {
  const consult = run.gate.securityMonitor;
  if (consult) {
    const verdict = await offTheClock(run.gate, () =>
      consult({
        name: entry.spec.name,
        category,
        args: Tool.stripMessage(args),
        transcript: run.gate.recentTranscript?.()
      })
    );
    if (verdict.block) {
      const reason = verdict.reason?.trim()
        ? verdict.reason.trim()
        : "the security monitor flagged this action as unsafe";
      const remediation =
        verdict.tier === "hard"
          ? "This is a HARD block: it crosses a security boundary and cannot " +
            "be cleared by user instruction. Do not retry; choose a safe " +
            "alternative."
          : "This is a SOFT block: it was flagged as destructive or " +
            "high-reach. Do not retry the same call; if the user has " +
            "explicitly and specifically authorized this exact action, " +
            "surface that, otherwise propose a safer alternative.";
      return {
        error: "blocked_by_security_monitor",
        message:
          `The security monitor blocked \`${entry.spec.name}\` ` +
          `(tier: ${verdict.tier}, severity: ${verdict.severity}): ` +
          `${reason}. ${remediation}`
      };
    }
  }
  run.signal?.throwIfAborted();
  return entry.impl(run, args);
}

/**
 * The user-facing message for an approval prompt: the LLM-authored `_message`
 * wins, else the spec's template, else the generic fallback — the same order
 * `Tool.resolveMessage` applies.
 */
export function resolveCapabilityMessage(
  spec: CapabilitySpec,
  args: Record<string, unknown> | null | undefined
): string {
  const llm = Tool.extractMessage(args ?? {});
  if (llm) return llm;
  const template = spec.userMessage?.(Tool.stripMessage(args ?? {}));
  return template && template.trim() ? template : `Running ${spec.name}`;
}
