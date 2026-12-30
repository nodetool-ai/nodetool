import type { Point } from "../types/index.js";

export interface LazyLeash {
  rawDoc: Point;
  tipDoc: Point;
}

/** A paint session publishes only to the cursor overlay on its own canvas. */
export function createLazyLeashState() {
  let current: LazyLeash | null = null;
  return {
    set(next: LazyLeash | null) { current = next; },
    get(): LazyLeash | null { return current; },
    clear() { current = null; }
  };
}
