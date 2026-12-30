/**
 * The permission gate contract: the mode, the category, the decision matrix,
 * the approval callback, and the context key a host publishes its gate under.
 *
 * It lives here rather than in `@nodetool-ai/agents` because the hosts that
 * run a workflow (`@nodetool-ai/execution`, the headless job runner) sit
 * below `agents` in the package graph and still have to set a gate on the
 * context they build. The ladder that reads the gate, the classification of
 * tool names, and the loops that gate through it stay in `agents`; this is
 * only what a host needs to say "this run is headless".
 *
 * Design: docs/AGENTS.md § "The permission gate",
 * packages/agents/docs/permission-gate.md § "Where the permission gate is set".
 */

import type { AccountSpendNotice } from "@nodetool-ai/protocol/guest";

export type { AccountSpendNotice };

/**
 * ProcessingContext variable key under which a host publishes the
 * `PermissionGateOptions` every loop under it must gate through.
 *
 * The gate has to reach loops the host never constructs: an `AgentNode` a chat
 * turn started through `run_node`, a JS script, a sub-agent several levels
 * down. The context bag is the one channel all of them already carry, and
 * `ProcessingContext.copy()` shallow-copies it, so a child context shares the
 * host's gate object rather than a clone — which is what makes
 * `set_permission_mode` mid-turn reach a node that started before it
 * (invariant I-1).
 *
 * Read it with `gateFromContext` in `@nodetool-ai/agents`, never directly: a
 * context with no gate on it is a host that forgot to set one, and the answer
 * there is a gate that denies every call past read, not "ungated".
 */
export const PERMISSION_GATE_CONTEXT_KEY = "nodetool_permission_gate";

/** How risky a tool is, independent of the active mode. */
export type PermissionCategory = "read" | "write" | "execute" | "external";

/** The user-selected permission mode for a chat turn. */
export type PermissionMode = "plan" | "default" | "auto";

/** What the gate decides to do with a single call before any user prompt. */
export type PermissionDecision = "allow" | "ask" | "block";

/**
 * The user's answer to an approval prompt. `allow` runs this call only,
 * `allow_for_chat` adds the rule key to the thread's `sessionAllow`, and
 * `allow_always` does the same and asks the host to persist the rule for the
 * user, so later chats start with it in {@link PermissionGateOptions.alwaysAllow}.
 */
export type ApprovalDecision =
  | "allow"
  | "allow_for_chat"
  | "allow_always"
  | "deny";

/** Every {@link ApprovalDecision}, for hosts that validate a wire value. */
export const APPROVAL_DECISIONS: readonly ApprovalDecision[] = [
  "allow",
  "allow_for_chat",
  "allow_always",
  "deny"
];

/**
 * Whether an answer lets the call run. Only the three allow answers do: a
 * value outside the union (an approver that resolves `undefined`, a stale
 * client) denies instead of running the call.
 */
export function isApprovingDecision(decision: ApprovalDecision): boolean {
  return (
    decision === "allow" ||
    decision === "allow_for_chat" ||
    decision === "allow_always"
  );
}

/** Whether an answer should stop the prompt for this rule key in this chat. */
export function grantsStandingApproval(decision: ApprovalDecision): boolean {
  return decision === "allow_for_chat" || decision === "allow_always";
}

/**
 * Record a standing answer on the gate after the call it answered was let
 * through. "Allow for this chat" goes into `sessionAllow`. "Always allow"
 * goes there only on a host without saved rules: a host that passes
 * `alwaysAllow` saves the rule itself and reloads the set every turn, so a
 * rule the user later sets back to Ask stops applying on the next message.
 * Copying it into `sessionAllow`, which lives as long as the chat, would keep
 * it in force in that chat until a reload.
 */
export function recordStandingApproval(
  gate: Pick<PermissionGateOptions, "sessionAllow" | "alwaysAllow">,
  ruleKey: string,
  decision: ApprovalDecision
): void {
  if (decision === "allow_for_chat") {
    gate.sessionAllow.add(ruleKey);
  } else if (decision === "allow_always" && gate.alwaysAllow === undefined) {
    gate.sessionAllow.add(ruleKey);
  }
}

/**
 * The matrix: `read` always runs; in `auto` everything runs; in `plan`
 * anything actionable is blocked; in `default` actionable calls ask.
 */
export function decidePermission(
  mode: PermissionMode,
  category: PermissionCategory
): PermissionDecision {
  if (category === "read") {
    return "allow";
  }
  if (mode === "auto") {
    return "allow";
  }
  if (mode === "plan") {
    return "block";
  }
  return "ask";
}

export interface ApprovalRequest {
  toolName: string;
  category: PermissionCategory;
  /** Tool arguments, with the reserved `_message` field stripped. */
  args: Record<string, unknown>;
  /** Resolved user-facing status (LLM `_message` or the tool's template). */
  message: string;
  /**
   * What the call will do, in plain sentences, for the approval dialog to ask
   * about. A high-risk code action supplies one (`execute_code`'s
   * `description`); most calls have none and the dialog shows `message`.
   */
  description?: string;
  /**
   * The key a standing answer ("Allow for this chat", "Always allow") is
   * stored under. Defaults to `toolName`. A capability that asks about one
   * target of a tool (an Apify actor) narrows it, so approving one actor
   * forever does not approve every actor.
   */
  ruleKey?: string;
  /**
   * This prompt asks even in `auto` mode: an escalation (a high-risk code
   * action, an Apify actor, a model download, account-billed MCP generation)
   * or a capability that always asks. A client that answers its open prompts
   * when the user switches to Auto must leave this one for the user.
   */
  asksInAuto?: boolean;
  /**
   * Account-billed generation spend notice attached when an MCP account
   * connection would spend plan credits instead of a USD API key.
   */
  spendNotice?: AccountSpendNotice;
}

export type RequestApproval = (
  request: ApprovalRequest
) => Promise<ApprovalDecision>;

/**
 * One actionable call, as the security monitor sees it. Structurally the
 * `PendingAction` the monitor in `@nodetool-ai/agents` evaluates; declared
 * here so the gate carries no dependency on the monitor.
 */
export interface PermissionGateAction {
  /** Tool name about to run. */
  name: string;
  /** Permission category of the tool. */
  category: PermissionCategory;
  /** Tool arguments (with the reserved `_message` field already stripped). */
  args: Record<string, unknown>;
  /** Recent transcript text, used to evaluate user-intent clearing of SOFT blocks. */
  transcript?: string;
}

/**
 * What the monitor answers. The ladder reads `block`, `reason`, and the two
 * labels it prints; the monitor's own narrower unions satisfy this shape.
 */
export interface PermissionGateVerdict {
  block: boolean;
  reason: string;
  severity: string;
  tier: string;
}

/**
 * A guest clock the gate can stop while a prompt is open. Structurally the
 * sandbox's `SandboxClock`; declared here so the gate carries no dependency
 * on the sandbox.
 */
export interface PermissionGateClock {
  /** Stop the guest's budget until the returned function is called. */
  suspend(): () => void;
  /** Milliseconds suspended so far, including a suspension still open. */
  suspendedMs(): number;
}

export interface PermissionGateOptions {
  mode: PermissionMode;
  /**
   * Tool names the user has approved for the rest of the chat. Shared (by
   * reference) across a thread so "Allow for this chat" sticks between turns.
   */
  sessionAllow: Set<string>;
  /**
   * Rule keys the user set to "Always allow", loaded by the host from the
   * user's saved tool rules. Consulted wherever `sessionAllow` is: a listed
   * tool runs without a prompt in `default` mode and skips the auto-mode
   * escalations. Plan mode still blocks it, because plan mode blocks by
   * category before any allow-list is read. Absent means no saved rules.
   */
  alwaysAllow?: ReadonlySet<string>;
  /** Round-trips an approval prompt to the UI and resolves with the answer. */
  requestApproval: RequestApproval;
  /**
   * Opt-in LLM-judge consult. When set, every actionable (non-read) tool call
   * that the mode/approval logic would otherwise run is first vetted by the
   * monitor; a `block` verdict stops execution with a structured error. This
   * is a plain callback (NOT the monitor class) so the gate carries no
   * provider/LLM dependency. Default undefined → the gate behaves exactly as
   * before, byte-for-byte. Read-class tools are NEVER consulted, even when set.
   */
  securityMonitor?: (
    action: PermissionGateAction
  ) => Promise<PermissionGateVerdict>;
  /**
   * The sandbox clock a code action runs on, when the call comes from one. The
   * gate stops it for the length of an approval prompt or a monitor consult:
   * that wait is the user's (or another model's), not the guest program's, and
   * charging it to the action's wall clock kills the program that asked.
   */
  clock?: PermissionGateClock;
  /**
   * Optional accessor for the recent transcript text, forwarded into the
   * monitor's {@link PermissionGateAction.transcript} so SOFT-block
   * user-intent clearing has evidence to reason over. Defaults to undefined →
   * empty transcript. Only invoked when {@link securityMonitor} is set.
   */
  recentTranscript?: () => string;
  /**
   * True when this gate represents a headless / unattended host with no human
   * sitting at an approval dialog (e.g. {@link headlessGate}, triggers,
   * schedules). Account-billed MCP generation checks `backgroundEnabled` on
   * these runs rather than prompting unless `executionMode === "manual"`.
   */
  isHeadless?: boolean;
  /**
   * Distinguishes an explicitly user-triggered manual workflow run
   * (`"manual"`) from an unattended/scheduled/trigger run (`"unattended"`),
   * independent of whether a headless gate is installed on the context.
   */
  executionMode?: "manual" | "unattended";
}

/**
 * Whether the user already approved this rule key, for this chat or always.
 * Every ladder site asks this instead of reading `sessionAllow` directly, so
 * a saved "Always allow" rule reaches the same places a chat grant does.
 */
export function isPreapproved(
  gate: Pick<PermissionGateOptions, "sessionAllow" | "alwaysAllow">,
  ruleKey: string
): boolean {
  if (gate.sessionAllow.has(ruleKey) || gate.alwaysAllow?.has(ruleKey) === true) {
    return true;
  }
  // A saved rule for the tool itself covers every target of a narrowed key
  // (`invoke_node` covers `invoke_node:<type>`). The Settings page lists and
  // saves tool names, so without this its Always allow would never match.
  const separator = ruleKey.indexOf(":");
  return separator > 0 && gate.alwaysAllow?.has(ruleKey.slice(0, separator)) === true;
}

/**
 * Why a headless host refuses an escalation, in one sentence naming it.
 *
 * Exported because two callers need the same words: the gate reports it when
 * it denies, and a host that runs headless on purpose (the CLI behind a pipe)
 * prints it once up front so the user is not left guessing why a later call
 * was refused.
 */
export function headlessDenialReason(hostName: string): string {
  return (
    `${hostName} runs without a user to ask, so calls the permission ladder ` +
    `escalates are denied.`
  );
}

/**
 * The gate for a host with nobody to ask: `auto`, denying every escalation.
 *
 * `decidePermission` allows read, write, execute and external outright in
 * `auto`, so this approver is reached only by a request the ladder itself
 * raises — a security-monitor consult, or a category that starts asking in
 * `auto` later. Denying is the only answer a host with no user can give
 * honestly: resolving `"allow"` would grant exactly what the escalation was
 * raised to withhold, and never resolving would hang the run (invariant I-4).
 *
 * `hostName` names the caller so the refusal says which host had no one to
 * ask, rather than only that something was refused.
 */
export function headlessGate(
  hostName: string,
  options?: { readonly executionMode?: "manual" | "unattended" }
): PermissionGateOptions {
  const reason = headlessDenialReason(hostName);
  const headlessDeny: RequestApproval = async (request) => {
    // Loud on the refusal (I-4): a denial nobody can see reads as a tool that
    // silently did nothing.
    console.warn(`Denied \`${request.toolName}\` without asking: ${reason}`);
    return "deny";
  };
  return {
    mode: "auto",
    sessionAllow: new Set<string>(),
    requestApproval: headlessDeny,
    isHeadless: true,
    executionMode: options?.executionMode ?? "unattended"
  };
}

/** Rule-key prefix for standing "Always allow" approvals of account-billed MCP generation. */
export const MCP_GENERATION_RULE_PREFIX = "mcp_generation:";

/** Standing approval rule key for an MCP connection (`mcp_generation:<server_id>`). */
export function mcpGenerationRuleKey(serverId: string): string {
  return `${MCP_GENERATION_RULE_PREFIX}${serverId}`;
}

/**
 * Notice attached when local polling stops on an account-billed generation
 * without confirmed remote cancellation (Issue #8414 D6/D7).
 */
export const ACCOUNT_SPEND_LOCAL_ABORT_NOTE =
  "Local polling stopped. The remote job may still finish and use credits on your account unless the service confirmed cancellation.";

/** Format an {@link AccountSpendNotice} without mixing service credits into USD totals. */
export function formatAccountSpendNotice(notice: AccountSpendNotice): string {
  const account = notice.accountLabel
    ? `${notice.service} (${notice.accountLabel})`
    : `your ${notice.service} account`;
  const count =
    notice.requestCount === 1
      ? "1 request"
      : `${notice.requestCount} requests`;
  const cost = notice.estimate
    ? `Estimated: ${notice.estimate.amount} ${notice.estimate.unit}`
    : `Cost not published by ${notice.service}`;
  const balance = notice.balance
    ? ` Balance: ${notice.balance.amount} ${notice.balance.unit}.`
    : "";
  return `Generate on ${account} (${count}). ${cost}.${balance}`;
}

export type AccountSpendSurface =
  | "interactive_ui"
  | "workflow_manual"
  | "agent"
  | "unattended";

export type AccountSpendDenialCode =
  | "generation_disabled"
  | "background_disabled"
  | "plan_mode"
  | "no_gate"
  | "denied";

export class AccountSpendDeniedError extends Error {
  readonly code: AccountSpendDenialCode;
  readonly notice: AccountSpendNotice;

  constructor(
    code: AccountSpendDenialCode,
    message: string,
    notice: AccountSpendNotice
  ) {
    super(message);
    this.name = "AccountSpendDeniedError";
    this.code = code;
    this.notice = notice;
  }
}

export interface AccountSpendPolicyInput {
  readonly serverId: string;
  readonly providerId: string;
  readonly service: string;
  readonly notice: AccountSpendNotice;
  readonly surface: AccountSpendSurface;
  readonly generationEnabled: boolean;
  readonly backgroundEnabled: boolean;
  readonly gate: PermissionGateOptions | null;
  readonly toolName?: string;
}

/**
 * Enforce the Issue #8414 D7 spend policy in the generation seam before any
 * account-billed MCP generation is dispatched:
 * - Requires `generationEnabled` on the connection.
 * - Unattended / background / headless runs require `backgroundEnabled: true`.
 * - Direct UI clicks and user-started workflows act as approval (notice shown beside the trigger).
 * - Agent / chat / sub-agent / sandbox calls ask even in `auto` mode unless
 *   preapproved via `mcp_generation:<server_id>` (and are always blocked in `plan` mode).
 */
export async function enforceAccountSpendPolicy(
  input: AccountSpendPolicyInput
): Promise<void> {
  const {
    serverId,
    providerId,
    service,
    notice,
    surface,
    generationEnabled,
    backgroundEnabled,
    gate,
    toolName
  } = input;

  if (!generationEnabled) {
    throw new AccountSpendDeniedError(
      "generation_disabled",
      `${service} generation is disabled for this connection. Enable "Use for generation" in Settings before generating.`,
      notice
    );
  }

  if (
    surface === "unattended" ||
    (gate?.isHeadless === true && gate.executionMode !== "manual")
  ) {
    if (!backgroundEnabled) {
      throw new AccountSpendDeniedError(
        "background_disabled",
        `Unattended ${service} generation is disabled for this connection. Enable "Allow in background runs" in Settings to run without a prompt.`,
        notice
      );
    }
    return;
  }

  if (surface === "interactive_ui" || surface === "workflow_manual") {
    return;
  }

  if (!gate) {
    throw new AccountSpendDeniedError(
      "no_gate",
      `Cannot run account-billed ${service} generation without an active permission gate.`,
      notice
    );
  }

  if (gate.mode === "plan") {
    throw new AccountSpendDeniedError(
      "plan_mode",
      `Cannot run account-billed ${service} generation in plan mode.`,
      notice
    );
  }

  const ruleKey = mcpGenerationRuleKey(serverId);
  if (isPreapproved(gate, ruleKey)) {
    return;
  }

  const summary = formatAccountSpendNotice(notice);
  const resumeClock = gate.clock?.suspend();
  let decision: ApprovalDecision;
  try {
    decision = await gate.requestApproval({
      toolName: toolName ?? "mcp_generation",
      category: "external",
      args: {
        provider: providerId,
        server_id: serverId,
        service
      },
      message: summary,
      description: summary,
      ruleKey,
      asksInAuto: true,
      spendNotice: notice
    });
  } finally {
    resumeClock?.();
  }

  if (!isApprovingDecision(decision)) {
    throw new AccountSpendDeniedError(
      "denied",
      `Account-billed ${service} generation was declined. ${summary}`,
      notice
    );
  }

  recordStandingApproval(gate, ruleKey, decision);
}
