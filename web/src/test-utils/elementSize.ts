const SIZE_PROPS = ["offsetWidth", "offsetHeight"] as const;

/**
 * jsdom reports every element as 0x0, and a virtualizer renders no rows when
 * its scroll container has no measurable size. Call this at the top of a
 * suite to give every `HTMLElement` a size for the suite's duration.
 */
export function stubElementSize(width = 400, height = 400): void {
  const original = SIZE_PROPS.map((key) => ({
    key,
    descriptor: Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)
  }));

  beforeAll(() => {
    Object.defineProperties(HTMLElement.prototype, {
      offsetWidth: { configurable: true, value: width },
      offsetHeight: { configurable: true, value: height }
    });
  });

  afterAll(() => {
    for (const { key, descriptor } of original) {
      if (descriptor) {
        Object.defineProperty(HTMLElement.prototype, key, descriptor);
      }
    }
  });
}
