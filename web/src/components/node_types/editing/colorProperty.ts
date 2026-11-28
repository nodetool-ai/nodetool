import { useCallback } from "react";

type Props = Record<string, unknown>;

/** The hex string stored in a `{ type: "color", value }` property. */
export const readColorProperty = (
  props: Props,
  name: string,
  fallback: string
): string =>
  String((props[name] as { value?: string } | undefined)?.value ?? fallback);

export const toColorProperty = (
  color: string | null,
  fallback: string
): { type: "color"; value: string } => ({
  type: "color",
  value: color ?? fallback
});

/** Current value and commit handler for one color property of a bespoke body. */
export const useColorProperty = (
  props: Props,
  name: string,
  fallback: string,
  setProperty: (name: string, value: unknown) => void,
  setPropertyComplete: () => void
): { color: string; onColorChange: (color: string | null) => void } => {
  const onColorChange = useCallback(
    (color: string | null) => {
      setProperty(name, toColorProperty(color, fallback));
      setPropertyComplete();
    },
    [setProperty, setPropertyComplete, name, fallback]
  );
  return { color: readColorProperty(props, name, fallback), onColorChange };
};
