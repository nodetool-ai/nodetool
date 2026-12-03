/**
 * Refinements, transforms and message functions that a compiled schema check
 * runs. Each is made by a factory exported from a module in this folder. The
 * zod schema and the generated check both call the factory with the same
 * arguments, so the rule has one implementation. The generator reads the
 * factory and its arguments from this registry. Modules here import no zod.
 */

export interface RuleRef {
  readonly factory: (...args: never[]) => WeakKey;
  readonly args: readonly unknown[];
}

const RULES = new WeakMap<WeakKey, RuleRef>();

/** Make a rule with `factory(...args)` and record how it was made. */
export function rule<A extends unknown[], R extends WeakKey>(factory: (...args: A) => R, ...args: A): R {
  const made = factory(...args);
  // Erase parameter variance to store heterogeneous factories in one WeakMap.
  RULES.set(made, { factory: factory as unknown as RuleRef["factory"], args });
  return made;
}

/** Record that `target`, such as a zod check, runs the rule `made`. */
export function attachRule(target: WeakKey, made: WeakKey): void {
  const ref = RULES.get(made);
  if (!ref) throw new Error("attachRule needs a value made by rule()");
  RULES.set(target, ref);
}

/** How a rule was made, or undefined for a function not made by `rule()`. */
export function ruleOf(made: WeakKey): RuleRef | undefined {
  return RULES.get(made);
}

/** The context a refinement receives. It is zod's refinement context. */
export interface RuleContext {
  addIssue(issue: { code: "custom"; path?: PropertyKey[]; message: string }): void;
}
