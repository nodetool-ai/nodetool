/**
 * Pure schema and declaration helpers for the `execute_code` CodeAct tool.
 *
 * Kept separate from `execute-code-contract.ts` so guest bundles can expose the
 * `execute_code` tool schema without pulling in the server capability registry
 * or permission tables.
 */

import { isString } from "../utils/type-guards.js";

export const EXECUTE_CODE_TOOL_NAME = "execute_code";

/** How much a code action claims it can cost the user if it goes wrong. */
export type ActionRisk = "low" | "high";

export const ACTION_RISK_VALUES = ["low", "high"] as const;

export const EXECUTE_CODE_INPUT_SCHEMA = {
  type: "object",
  properties: {
    title: {
      type: "string",
      description: "3-8 words shown to the user while the action runs."
    },
    risk: {
      type: "string",
      enum: ACTION_RISK_VALUES,
      description:
        '"high" if it deletes, overwrites, publishes, sends outside this ' +
        'account or spends money, or if unsure. Otherwise "low".'
    },
    description: {
      type: "string",
      description:
        'For "high": what it changes, sends or spends, in plain sentences ' +
        'for the approval dialog. "" for "low".'
    },
    code: {
      type: "string",
      description: "The JavaScript program."
    },
    timeout_seconds: {
      type: "integer",
      description:
        "Wall-clock limit for this action in seconds, 1-3600. Long enough " +
        "for any job the program waits on."
    }
  },
  required: ["title", "risk", "description", "code", "timeout_seconds"],
  additionalProperties: false
} as const;

/** The display label for a code action: its title, else a generic fallback. */
export function executeCodeMessage(args: Record<string, unknown>): string {
  const title = isString(args?.["title"]) ? args["title"].trim() : "";
  return title || "Executing code action";
}

/**
 * The plain-language account of a code action, for the approval dialog. Empty
 * when the model wrote none — the dialog then falls back to the title.
 */
export function executeCodeDescription(
  args: Record<string, unknown> | null | undefined
): string {
  const raw = args?.["description"];
  return isString(raw) ? raw.trim() : "";
}

/** The risk a call declared, reading anything unrecognized as `high`. */
export function declaredActionRisk(
  args: Record<string, unknown> | null | undefined
): ActionRisk {
  return args?.["risk"] === "low" ? "low" : "high";
}

/** Refusal carries the observation text the model sees instead of a result. */
export type ActionAdmission =
  | { allowed: true }
  | { allowed: false; error: string };
