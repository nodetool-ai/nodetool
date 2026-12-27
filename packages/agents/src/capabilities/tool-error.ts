import { isObjectLike, isString } from "../utils/type-guards.js";

/** A capability result that refuses or fails the call, with the reason for the agent. */
export type ToolError = { error: string };

export function isToolError(value: unknown): value is ToolError {
  return isObjectLike(value) && isString(value["error"]);
}
