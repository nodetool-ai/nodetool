/**
 * Named type predicates for the representation checks this package makes on
 * values from the file system, child processes and caught errors.
 *
 * Each predicate is generic over its input, so a caller keeps the declared
 * type of what it holds and the predicate only adds what the check proves.
 */

/** A string value. */
export function isString<T>(value: T): value is T & string {
  return typeof value === "string";
}

/** A non-null object, arrays and functions excluded. */
export function isNonNullObject<T>(value: T): value is T & object {
  return typeof value === "object" && value !== null;
}

/** A callable slot on an object whose shape is only partly known. */
export function isCallable<T>(value: T): value is T & ((...args: never[]) => void) {
  return typeof value === "function";
}

/** A value with a callable `then`: a promise or another thenable. */
export function isThenable<T>(value: T): value is T & PromiseLike<void> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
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

/** Whether `cause` is a system error whose errno code is one of `codes`. */
export function isErrnoCode(cause: unknown, ...codes: string[]): boolean {
  return hasErrnoCode(cause) && codes.includes(cause.code);
}
