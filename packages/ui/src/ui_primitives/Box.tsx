/**
 * Box primitive.
 *
 * Fast path renders semantic HTML with `.nt-box` and zero MUI/Emotion
 * invocation when no `sx`, MUI system shorthand prop, or Emotion-generated
 * `css-*` className is present. Delegates to MUI `Box` otherwise so `@layer mui`
 * styles are never shadowed by `@layer nt.components` rules and MUI system props
 * keep identical semantics.
 */

import React, { forwardRef } from "react";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { isNumber, isString } from "../utils/typePredicates.js";
import { getSpacingPx } from "./spacing.js";

export type { BoxProps };

const EMOTION_CLASS_PATTERN = /(?:^|\s)css-[a-z0-9]/i;
const DOTTED_PALETTE_COLOR_PATTERN = /^[a-z][a-z0-9]*\.[a-z0-9_.]+$/i;

/**
 * Every prop key extracted by `@mui/system`'s `defaultSxConfig` (`extendSxProp`).
 * Any prop in this set triggers the MUI fallback so system props never leak as
 * invalid DOM attributes and always respect MUI theme transforms.
 */
const MUI_SYSTEM_PROP_KEYS: ReadonlySet<string> = new Set([
  "sx",
  "classes",
  // borders
  "border",
  "borderTop",
  "borderRight",
  "borderBottom",
  "borderLeft",
  "borderColor",
  "borderTopColor",
  "borderRightColor",
  "borderBottomColor",
  "borderLeftColor",
  "outline",
  "outlineColor",
  "borderRadius",
  // palette
  "color",
  "bgcolor",
  "backgroundColor",
  // spacing
  "p",
  "pt",
  "pr",
  "pb",
  "pl",
  "px",
  "py",
  "padding",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "paddingX",
  "paddingY",
  "paddingInline",
  "paddingInlineStart",
  "paddingInlineEnd",
  "paddingBlock",
  "paddingBlockStart",
  "paddingBlockEnd",
  "m",
  "mt",
  "mr",
  "mb",
  "ml",
  "mx",
  "my",
  "margin",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "marginX",
  "marginY",
  "marginInline",
  "marginInlineStart",
  "marginInlineEnd",
  "marginBlock",
  "marginBlockStart",
  "marginBlockEnd",
  // display
  "displayPrint",
  "display",
  "overflow",
  "textOverflow",
  "visibility",
  "whiteSpace",
  // flexbox
  "flexBasis",
  "flexDirection",
  "flexWrap",
  "justifyContent",
  "alignItems",
  "alignContent",
  "order",
  "flex",
  "flexGrow",
  "flexShrink",
  "alignSelf",
  "justifyItems",
  "justifySelf",
  // grid
  "gap",
  "rowGap",
  "columnGap",
  "gridColumn",
  "gridRow",
  "gridAutoFlow",
  "gridAutoColumns",
  "gridAutoRows",
  "gridTemplateColumns",
  "gridTemplateRows",
  "gridTemplateAreas",
  "gridArea",
  // positions
  "position",
  "zIndex",
  "top",
  "right",
  "bottom",
  "left",
  // shadows
  "boxShadow",
  // sizing
  "width",
  "maxWidth",
  "minWidth",
  "height",
  "maxHeight",
  "minHeight",
  "boxSizing",
  // typography
  "font",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "letterSpacing",
  "textTransform",
  "lineHeight",
  "textAlign",
  "typography"
]);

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

/**
 * Returns true when `className` contains an Emotion-generated `css-*` class
 * (from `css={...}` or `styled(Primitive)`), whose rules live in `@layer mui`.
 */
export const hasEmotionClassName = (className: string | undefined): boolean =>
  isString(className) && EMOTION_CLASS_PATTERN.test(className);

/** Returns true when `props` contains any defined MUI system prop key. */
export const hasMuiSystemProps = (props: Record<string, unknown>): boolean => {
  for (const key in props) {
    if (props[key] !== undefined && MUI_SYSTEM_PROP_KEYS.has(key)) {
      return true;
    }
  }
  return false;
};

/** Returns true for MUI palette dot-path strings like `"text.secondary"`. */
export const isDottedPaletteColor = (color: string | undefined): boolean =>
  isString(color) && DOTTED_PALETTE_COLOR_PATTERN.test(color);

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

export type CssVarStyle = React.CSSProperties & Record<`--nt-${string}`, string | undefined>;

const BoxBase = forwardRef<HTMLElement, BoxProps>((props, ref) => {
  const { sx, className, component, children, ...rest } = props;

  if (
    sx !== undefined ||
    hasEmotionClassName(className) ||
    hasMuiSystemProps(rest as Record<string, unknown>)
  ) {
    return <MuiBox ref={ref} {...props} />;
  }

  return React.createElement(
    component ?? "div",
    { ref, className: joinClassNames("nt-box", className), ...rest },
    children
  );
});

BoxBase.displayName = "Box";

export const Box: typeof MuiBox = BoxBase as unknown as typeof MuiBox;
