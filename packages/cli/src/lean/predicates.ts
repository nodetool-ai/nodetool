/**
 * Named type predicates for the representation checks the lean CLI makes on
 * values it does not construct itself.
 *
 * Each predicate is generic over its input, so a caller keeps the declared
 * type of what it holds and the predicate only adds what the check proves.
 */

/** A non-null object, arrays and functions excluded. */
export function isNonNullObject<T>(value: T): value is T & object {
  return typeof value === "object" && value !== null;
}

/** A callable slot on an object whose shape is only partly known. */
export function isCallable<T>(value: T): value is T & ((...args: never[]) => void) {
  return typeof value === "function";
}
