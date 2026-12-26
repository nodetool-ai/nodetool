import { useCallback, useState } from "react";

/**
 * True from the first time the element is on screen, and it stays true. A card
 * uses it to put off a fetch or a render until someone can see the result.
 * An environment without `IntersectionObserver` counts as on screen.
 */
export const useHasBeenInView = (): [
  ref: (element: Element | null) => (() => void) | undefined,
  hasBeenInView: boolean
] => {
  const [hasBeenInView, setHasBeenInView] = useState(
    () => typeof IntersectionObserver === "undefined"
  );
  const ref = useCallback(
    (element: Element | null) => {
      if (!element || hasBeenInView) {
        return undefined;
      }
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setHasBeenInView(true);
        }
      });
      observer.observe(element);
      return () => observer.disconnect();
    },
    [hasBeenInView]
  );
  return [ref, hasBeenInView];
};
