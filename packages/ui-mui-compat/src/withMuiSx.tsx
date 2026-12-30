/**
 * MUI `sx` and system-prop compatibility wrappers for layer F5 (`web/`).
 *
 * Evaluates MUI `SxProps<Theme>` against the active MUI `Theme` via
 * `@mui/system`'s `unstable_styleFunctionSx` and emits CSS rules through a
 * dedicated Emotion cache wrapped in top-level `@layer nt.overrides { ... }`.
 *
 * Because the cache is independent of `StyledEngineProvider enableCssLayer`
 * (which wraps MUI styles in `@layer mui`), emitted rules land directly in the
 * top-level `nt.overrides` cascade layer and override `@layer nt.components`
 * and `@layer nt.editors` without any MUI fallback code inside `@nodetool-ai/ui`.
 */

import type React from "react";
import {
  forwardRef,
  useInsertionEffect,
  useRef,
  type ComponentPropsWithoutRef,
  type ComponentRef,
  type ElementType,
  type ForwardRefExoticComponent,
  type PropsWithoutRef,
  type RefAttributes
} from "react";
import createCache, { type EmotionCache } from "@emotion/cache";
import { serializeStyles, type SerializedStyles } from "@emotion/serialize";
import { insertStyles } from "@emotion/utils";
import { useTheme, type SxProps, type Theme } from "@mui/material/styles";
import {
  unstable_styleFunctionSx,
  type SystemProps
} from "@mui/system";

export const NT_SX_CACHE_KEY = "nt-sx";
export const NT_SX_LAYER_NAME = "nt.overrides";
const JSDOM_MIRROR_ATTR = "data-nt-sx-jsdom-compat";
const DOTTED_PALETTE_COLOR_PATTERN = /^[a-z][a-z0-9]*\.[a-z0-9_.]+$/i;

/** Returns true for MUI palette dot-path strings such as `"text.secondary"` or `"error.main"`. */
export function isDottedPaletteColor(value: unknown): value is string {
  return typeof value === "string" && DOTTED_PALETTE_COLOR_PATTERN.test(value);
}

/**
 * Every prop key handled by `@mui/system`'s default `sx` config.
 * Non-reserved keys on Box/Typography-family wrappers are extracted and
 * compiled into `@layer nt.overrides` so they never leak onto DOM elements.
 */
export const MUI_SYSTEM_PROP_KEYS: ReadonlySet<string> = new Set([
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

/** Joins defined non-empty class name segments with a single space. */
export function joinClassNames(
  ...parts: Array<string | false | null | undefined>
): string | undefined {
  let out = "";
  for (const part of parts) {
    if (part) {
      out = out ? `${out} ${part}` : part;
    }
  }
  return out || undefined;
}

/**
 * Engines without native CSS Cascade Layers support (specifically jsdom) drop
 * rules inside `@layer` when computing `window.getComputedStyle`. Real browsers
 * define `CSSLayerBlockRule` and never use this mirror.
 */
function needsJsdomLayerMirror(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof (globalThis as { CSSLayerBlockRule?: unknown }).CSSLayerBlockRule ===
      "undefined"
  );
}

interface JsdomMirrorState {
  styleEl: HTMLStyleElement;
  insertedNames: Set<string>;
}

let cachedNtSxCache: EmotionCache | null = null;
let cachedJsdomMirror: JsdomMirrorState | null = null;

function getJsdomMirror(): JsdomMirrorState | null {
  if (!needsJsdomLayerMirror() || !document.head) {
    return null;
  }
  if (cachedJsdomMirror && cachedJsdomMirror.styleEl.isConnected) {
    return cachedJsdomMirror;
  }
  let styleEl = document.head.querySelector<HTMLStyleElement>(
    `style[${JSDOM_MIRROR_ATTR}]`
  );
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.setAttribute(JSDOM_MIRROR_ATTR, "true");
    document.head.appendChild(styleEl);
  }
  cachedJsdomMirror = {
    styleEl,
    insertedNames: new Set()
  };
  return cachedJsdomMirror;
}

function createNtSxCache(): EmotionCache {
  const cache = createCache({ key: NT_SX_CACHE_KEY });
  const prevInsert = cache.insert;
  cache.insert = (selector, serialized, sheet, shouldCache) => {
    const rawStyles = serialized.styles;
    const isAlreadyLayered = /^\s*@layer\b/.test(rawStyles);
    const layeredSerialized: SerializedStyles = isAlreadyLayered
      ? serialized
      : {
          ...serialized,
          styles: `@layer ${NT_SX_LAYER_NAME} {${rawStyles}}`
        };

    const result = prevInsert(selector, layeredSerialized, sheet, shouldCache);

    if (!isAlreadyLayered && needsJsdomLayerMirror()) {
      const mirror = getJsdomMirror();
      if (mirror && !mirror.insertedNames.has(serialized.name)) {
        mirror.insertedNames.add(serialized.name);
        const mirrorSheet = {
          insert(rule: string) {
            mirror.styleEl.appendChild(document.createTextNode(rule));
          }
        } as typeof sheet;
        prevInsert(selector, serialized, mirrorSheet, false);
      }
    }

    return result;
  };
  return cache;
}

/** Returns the singleton Emotion cache emitting top-level `@layer nt.overrides` rules. */
export function getNtSxCache(): EmotionCache {
  if (cachedNtSxCache) {
    if (
      typeof document === "undefined" ||
      cachedNtSxCache.sheet.tags.length === 0 ||
      cachedNtSxCache.sheet.tags[0]?.isConnected
    ) {
      return cachedNtSxCache;
    }
  }
  cachedNtSxCache = createNtSxCache();
  return cachedNtSxCache;
}

/** Resets the singleton cache and jsdom mirror between isolated unit tests. */
export function resetNtSxCacheForTests(): void {
  if (cachedNtSxCache) {
    cachedNtSxCache.sheet.flush();
    cachedNtSxCache = null;
  }
  if (cachedJsdomMirror) {
    cachedJsdomMirror.styleEl.remove();
    cachedJsdomMirror = null;
  }
}

type SxItem = Exclude<SxProps<Theme>, ReadonlyArray<unknown>>;

function flattenSx(
  sx: SxProps<Theme> | null | undefined | false | true,
  out: SxItem[]
): void {
  if (!sx || sx === true) {
    return;
  }
  if (Array.isArray(sx)) {
    for (const entry of sx) {
      flattenSx(entry as SxProps<Theme> | null | undefined | false | true, out);
    }
    return;
  }
  out.push(sx as SxItem);
}

/**
 * Evaluates a MUI `SxProps<Theme>` value against `theme` and returns Emotion's
 * serialized stylesheet entry, or `undefined` when empty.
 */
export function compileMuiSx(
  sx: SxProps<Theme> | null | undefined | false | true,
  theme: Theme
): SerializedStyles | undefined {
  if (!sx || sx === true) {
    return undefined;
  }
  let normalized: SxProps<Theme>;
  if (Array.isArray(sx)) {
    const flat: SxItem[] = [];
    flattenSx(sx, flat);
    if (flat.length === 0) {
      return undefined;
    }
    normalized = flat.length === 1 ? flat[0] : flat;
  } else {
    normalized = sx;
  }

  const resolved = unstable_styleFunctionSx({
    sx: normalized,
    theme
  });
  if (!resolved) {
    return undefined;
  }
  const serialized = serializeStyles(
    (Array.isArray(resolved) ? resolved : [resolved]) as Parameters<
      typeof serializeStyles
    >[0]
  );
  if (!serialized.styles) {
    return undefined;
  }
  return serialized;
}

/**
 * Compiles `sx` against the live MUI `Theme` and inserts its rule into top-level
 * `@layer nt.overrides`, returning the generated class name (or `undefined` when
 * `sx` is unset/empty).
 */
export function useSxClassName(
  sx: SxProps<Theme> | null | undefined | false | true
): string | undefined {
  const theme = useTheme();
  const serialized = sx && sx !== true ? compileMuiSx(sx, theme) : undefined;
  const serializedRef = useRef<SerializedStyles | undefined>(serialized);
  serializedRef.current = serialized;
  const name = serialized?.name;

  useInsertionEffect(() => {
    const current = serializedRef.current;
    if (!current) {
      return;
    }
    const cache = getNtSxCache();
    if (cache.inserted[current.name] === undefined) {
      insertStyles(cache, current, false);
    }
  }, [name]);

  return name ? `${NT_SX_CACHE_KEY}-${name}` : undefined;
}

/**
 * Merges multiple optional `SxProps<Theme>` inputs into one `SxProps<Theme>`
 * (preserving left-to-right override order) without allocating when <= 1 is set.
 */
export function mergeSxProps(
  ...inputs: Array<SxProps<Theme> | null | undefined | false | true>
): SxProps<Theme> | undefined {
  let single: SxProps<Theme> | undefined;
  let list: SxItem[] | undefined;

  for (const input of inputs) {
    if (!input || input === true) {
      continue;
    }
    if (!single && !list) {
      single = input;
      continue;
    }
    if (!list) {
      list = [];
      flattenSx(single, list);
      single = undefined;
    }
    flattenSx(input, list);
  }

  if (list) {
    return list.length === 0 ? undefined : list;
  }
  return single;
}

export interface ExtractedSystemProps<TProps> {
  sx: SxProps<Theme> | undefined;
  rest: TProps;
}

/**
 * Splits `sx`, `classes`, and non-reserved MUI system shorthand props out of
 * `props` so they can be compiled into `@layer nt.overrides` without leaking
 * invalid attributes onto DOM nodes. Zero allocations on the fast path.
 */
export function extractMuiSystemProps<TProps extends Record<string, unknown>>(
  props: TProps,
  reservedKeys?: ReadonlySet<string>
): ExtractedSystemProps<TProps> {
  let hasSpecial = false;
  let hasSystemProp = false;

  for (const key in props) {
    if (props[key] === undefined) {
      continue;
    }
    if (key === "sx" || key === "classes") {
      hasSpecial = true;
    } else if (
      MUI_SYSTEM_PROP_KEYS.has(key) &&
      (!reservedKeys || !reservedKeys.has(key))
    ) {
      hasSpecial = true;
      hasSystemProp = true;
    }
  }

  if (!hasSpecial) {
    return { sx: undefined, rest: props };
  }

  const rest: Record<string, unknown> = {};
  const systemObj: Record<string, unknown> = {};
  let explicitSx: SxProps<Theme> | undefined;

  for (const key in props) {
    const value = props[key];
    if (key === "sx") {
      explicitSx = value as SxProps<Theme> | undefined;
      continue;
    }
    if (key === "classes") {
      continue;
    }
    if (
      value !== undefined &&
      MUI_SYSTEM_PROP_KEYS.has(key) &&
      (!reservedKeys || !reservedKeys.has(key))
    ) {
      systemObj[key] = value;
      continue;
    }
    rest[key] = value;
  }

  const combinedSx = hasSystemProp
    ? mergeSxProps(systemObj as SxProps<Theme>, explicitSx)
    : explicitSx;

  return {
    sx: combinedSx,
    rest: rest as TProps
  };
}

export interface WithMuiSxProps {
  /** MUI `sx` override compiled into top-level `@layer nt.overrides`. */
  sx?: SxProps<Theme>;
}

export type MuiSxComponent<TComponent extends ElementType> =
  ForwardRefExoticComponent<
    PropsWithoutRef<ComponentPropsWithoutRef<TComponent> & WithMuiSxProps> &
      RefAttributes<ComponentRef<TComponent>>
  >;

/**
 * Adds MUI `sx?: SxProps<Theme>` support to any `@nodetool-ai/ui` primitive.
 * When `sx` is omitted, no CSS compilation or style injection runs.
 */
export function withMuiSx<
  TComponent extends ElementType
>(
  BaseComponent: TComponent,
  displayName?: string
): MuiSxComponent<TComponent> {
  type BaseProps = ComponentPropsWithoutRef<TComponent>;
  type WrappedProps = BaseProps & WithMuiSxProps;
  const Base = BaseComponent as unknown as React.ComponentType<
    Record<string, unknown>
  >;

  const Wrapped = forwardRef<ComponentRef<TComponent>, WrappedProps>(
    (props, ref) => {
      const { sx, className, ...rest } = props as WrappedProps & {
        className?: string;
      };
      const sxClass = useSxClassName(sx);
      const mergedClassName =
        sxClass === undefined ? className : joinClassNames(className, sxClass);
      const finalProps: Record<string, unknown> = {
        ...rest,
        ...(mergedClassName !== undefined ? { className: mergedClassName } : undefined),
        ...(ref !== null ? { ref } : undefined)
      };
      return <Base {...finalProps} />;
    }
  );

  const baseName =
    displayName ??
    (typeof BaseComponent === "string"
      ? BaseComponent
      : (BaseComponent as { displayName?: string; name?: string }).displayName ||
        (BaseComponent as { displayName?: string; name?: string }).name ||
        "Component");
  Wrapped.displayName = baseName;

  return Wrapped;
}

export type MuiSystemCompatProps<TBaseProps> = Omit<
  SystemProps<Theme>,
  keyof TBaseProps
> & {
  sx?: SxProps<Theme>;
  classes?: Record<string, string>;
};

/**
 * Adds MUI `sx` AND MUI system shorthand props (`p`, `mt`, `bgcolor`, `display`,
 * `width`, `gridTemplateColumns`, etc.) to Box/Typography-family primitives.
 * Keys listed in `reservedKeys` are left untouched for the base primitive.
 */
export function withMuiSystemSx<
  TComponent extends ElementType
>(
  BaseComponent: TComponent,
  reservedKeys?: ReadonlySet<string>,
  displayName?: string
): ForwardRefExoticComponent<
  PropsWithoutRef<
    ComponentPropsWithoutRef<TComponent> &
      MuiSystemCompatProps<ComponentPropsWithoutRef<TComponent>>
  > &
    RefAttributes<ComponentRef<TComponent>>
> {
  type BaseProps = ComponentPropsWithoutRef<TComponent>;
  type WrappedProps = BaseProps & MuiSystemCompatProps<BaseProps>;
  const Base = BaseComponent as unknown as React.ComponentType<
    Record<string, unknown>
  >;

  const Wrapped = forwardRef<ComponentRef<TComponent>, WrappedProps>(
    (props, ref) => {
      const { sx, rest } = extractMuiSystemProps(
        props as unknown as Record<string, unknown>,
        reservedKeys
      );
      const sxClass = useSxClassName(sx);
      const existingClassName = rest.className as string | undefined;
      const mergedClassName =
        sxClass === undefined
          ? existingClassName
          : joinClassNames(existingClassName, sxClass);
      const finalProps: Record<string, unknown> = {
        ...rest,
        ...(mergedClassName !== undefined ? { className: mergedClassName } : undefined),
        ...(ref !== null ? { ref } : undefined)
      };
      return <Base {...finalProps} />;
    }
  );

  const baseName =
    displayName ??
    (typeof BaseComponent === "string"
      ? BaseComponent
      : (BaseComponent as { displayName?: string; name?: string }).displayName ||
        (BaseComponent as { displayName?: string; name?: string }).name ||
        "Component");
  Wrapped.displayName = baseName;

  return Wrapped;
}
