import { stub } from "./doubles";

/**
 * Installs a `window.matchMedia` for jsdom, which has none. A query matches
 * when `matches(query)` returns true. Callers restore the original in
 * `afterEach`.
 */
export function mockMatchMedia(matches: (query: string) => boolean): void {
  window.matchMedia = jest.fn((query: string) =>
    stub<MediaQueryList>({
      matches: matches(query),
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn()
    })
  );
}

/** `(pointer: coarse)` matches when `coarse` is true, as on a phone. */
export function mockCoarsePointer(coarse: boolean): void {
  mockMatchMedia((query) => coarse && query.includes("pointer: coarse"));
}
