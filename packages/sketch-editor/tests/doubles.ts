/**
 * The members of `T` a double may supply, at any depth: every name and value
 * type is still checked, only the obligation to supply all of them is lifted.
 * Functions keep their call type; array elements are relaxed the same way the
 * members of an object are.
 */
export type PartialMembers<T> = T extends Function
  ? T
  : T extends readonly (infer E)[]
    ? T | PartialMembers<E>[]
    : T extends object
      ? T | { [K in keyof T]?: PartialMembers<T[K]> }
      : T;

/**
 * Builds a double for `T` out of the members the unit under test reads.
 *
 * Every member passed is checked against `T`, so renaming or re-typing a field
 * breaks the test at compile time instead of at run time.
 */
export function stub<T>(members: PartialMembers<T>): T {
  // SAFETY: the caller supplies the members the unit under test reads; the
  // rest of `T` is never touched on the path under test, and a test that does
  // touch one fails loudly on `undefined`.
  return members as T;
}

export function installGlobal<T>(name: string, value: T): void {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true
  });
}
