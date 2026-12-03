import { z } from "zod";
import { attachRule, rule, type RuleContext } from "../schema-rules/registry.js";

/**
 * A `superRefine` check whose refinement is a rule from `schema-rules/`, so
 * the compiled schema check can run the same rule. Use it with `.check()`.
 */
export function superRefineRule<T, A extends unknown[]>(
  factory: (...args: A) => (value: T, context: RuleContext) => void,
  ...args: A
): z.core.$ZodCheck<T> {
  const refinement = rule(factory, ...args);
  const check = z.superRefine<T>(refinement);
  attachRule(check, refinement);
  return check;
}
