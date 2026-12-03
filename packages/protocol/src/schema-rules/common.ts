/** Refinements shared by several save inputs. */

/** True for an object with at least one own key. */
export const hasAnyField = () => (value: Record<string, unknown>): boolean => Object.keys(value).length > 0;

/** True when at least one of `keys` is set. */
export const someFieldSet = (keys: readonly string[]) => (value: Record<string, unknown>): boolean =>
  keys.some((key) => value[key] !== undefined);
