/**
 * Box primitive.
 *
 * Renders semantic HTML with `.nt-box` and zero runtime style overhead.
 */

import React, { forwardRef } from "react";
import { isNumber } from "../utils/typePredicates.js";
import { getSpacingPx } from "./spacing.js";

export interface BoxProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Underlying element or component to render. Defaults to `"div"`. */
  component?: React.ElementType;
  /** Optional polymorphic HTML attributes when rendering non-div elements. */
  href?: string;
  target?: string;
  rel?: string;
  download?: string;
  type?: string;
  disabled?: boolean;
  htmlFor?: string;
  src?: string;
  alt?: string;
  width?: number | string;
  height?: number | string;
  name?: string;
  value?: string | number | readonly string[];
  readOnly?: boolean;
  placeholder?: string;
  maxLength?: number;
  rows?: number;
  cols?: number;
  min?: number | string;
  max?: number | string;
  step?: number | string;
}

/** Canonical spacing unit numbers mapped to `--nt-space-*` token suffixes. */
export const SPACING_UNIT_TOKEN: Readonly<Record<number, string>> = {
  0: "none",
  0.5: "micro",
  1: "xs",
  1.5: "sm",
  2: "md",
  3: "lg",
  4: "xl",
  6: "xxl",
  8: "xxxl"
};

/** Joins defined non-empty class name segments with a single space. */
export const joinClassNames = (...parts: Array<string | false | undefined>): string => {
  let out = "";
  for (const part of parts) {
    if (part) {
      out = out ? `${out} ${part}` : part;
    }
  }
  return out;
};

/** Resolves a spacing prop (theme units or CSS string) into a token suffix or custom CSS value. */
export const resolveSpacingModifier = (
  value: number | string | undefined
): { token?: string; custom?: string } => {
  if (value === undefined) {
    return {};
  }
  if (isNumber(value)) {
    const token = SPACING_UNIT_TOKEN[value];
    if (token !== undefined) {
      return { token };
    }
    return { custom: getSpacingPx(value) };
  }
  return { custom: value };
};

export type CssVarStyle = React.CSSProperties & {
  [key: `--nt-${string}`]: string | undefined;
};

type BoxPolymorphicExtras = Partial<
  Pick<
    BoxProps,
    | "href"
    | "target"
    | "rel"
    | "download"
    | "type"
    | "disabled"
    | "htmlFor"
    | "src"
    | "alt"
    | "width"
    | "height"
    | "name"
    | "value"
    | "readOnly"
    | "placeholder"
    | "maxLength"
    | "rows"
    | "cols"
    | "min"
    | "max"
    | "step"
  >
>;

export type PolymorphicBoxProps<C extends React.ElementType = "div"> = {
  component?: C;
} & Omit<React.ComponentPropsWithRef<C>, "component"> &
  BoxPolymorphicExtras;

interface BoxComponent {
  <C extends React.ElementType = "div">(
    props: PolymorphicBoxProps<C>
  ): React.ReactElement | null;
  displayName?: string;
}

const BoxBase = forwardRef<HTMLElement, BoxProps>((props, ref) => {
  const { className, component, children, ...rest } = props;

  return React.createElement(
    component ?? "div",
    { ref, className: joinClassNames("nt-box", className), ...rest },
    children
  );
});

BoxBase.displayName = "Box";

export const Box: BoxComponent = BoxBase as unknown as BoxComponent;
