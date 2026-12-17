/**
 * Named type predicates for the representation checks this package makes on
 * lock handles and caught errors.
 *
 * Each predicate is generic over its input, so a caller keeps the declared
 * type of what it holds and the predicate only adds what the check proves.
 */

/** A callable slot on an object whose shape is only partly known. */
export function isCallable<T>(value: T): value is T & ((...args: never[]) => void) {
  return typeof value === "function";
}

/** A thrown value that carries a string errno `code`, as Node system errors do. */
export function hasErrnoCode<T>(cause: T): cause is T & { readonly code: string } {
  return (
    (typeof cause === "object" || typeof cause === "function") &&
    cause !== null &&
    "code" in cause &&
    typeof cause.code === "string"
  );
}
