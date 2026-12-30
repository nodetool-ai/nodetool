/**
 * EditorButton
 *
 * A semantic button primitive for editor/node UI styled via
 * `@layer nt.components`, maintaining ReactFlow `nodrag` behavior. Falls back
 * to MUI Button when a caller passes `sx`, an Emotion `css-*` className, or
 * MUI `classes` so `@layer mui` styles are never shadowed.
 *
 * Accepts semantic props for state-based styling:
 * - `density`: Controls compact vs normal sizing
 * - `loading`: The button's action is waiting on a response
 */

import React, { memo, type CSSProperties, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Button, type ButtonProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { useEditorScope } from "./EditorUiContext.js";
import { editorClassNames, cn } from "./editorUtils.js";
import { ButtonSpinner } from "../ui_primitives/ButtonSpinner.js";
import { hasEmotionClassName } from "../ui_primitives/Box.js";
import {
  BORDER_RADIUS,
  CONTROL,
  getSpacingPx,
  SPACING,
  Tooltip
} from "../ui_primitives/index.js";

export type EditorButtonTone =
  | "primary"
  | "secondary"
  | "success"
  | "error"
  | "info"
  | "warning"
  | "inherit";

export interface EditorButtonProps extends Omit<ButtonProps, "size"> {
  /**
   * Density variant
   */
  density?: "compact" | "normal";
  /**
   * Semantic tone alias for `color`.
   */
  tone?: EditorButtonTone;
  /**
   * Button size. When provided, overrides the density-based height.
   */
  size?: "small" | "medium" | "large";
  /**
   * Polymorphic element override (e.g. `"a"` or a router Link).
   */
  component?: React.ElementType;
  /**
   * Link target (for use as an anchor element)
   */
  href?: string;
  target?: string;
  rel?: string;
  /** Saves the href instead of navigating to it; "" keeps the server's name. */
  download?: string;
  ref?: Ref<HTMLButtonElement>;
  /**
   * Explains the button on hover and keyboard focus. Use it instead of a
   * native `title`. It describes the button and leaves its label alone, and
   * it still shows while the button is disabled.
   */
  tooltip?: ReactNode;
  /** Keyboard shortcut shown in the tooltip, e.g. ["Ctrl", "Enter"] */
  shortcut?: string[];
  /**
   * Why the button is disabled. Replaces the tooltip while `disabled` is set,
   * so the user learns what to do instead of seeing nothing.
   */
  disabledReason?: ReactNode;
  /**
   * The action this button started is waiting on a response. The start icon
   * becomes the button spinner, the label stays, and the button is disabled
   * until it settles. Pass a busy label ("Saving…") as children if the label
   * should change too.
   */
  loading?: boolean;
}

type EditorButtonCssVars = CSSProperties & {
  "--nt-editor-btn-contrast"?: string;
};

function EditorButtonMuiFallback({
  density = "compact",
  tone,
  color,
  size,
  href,
  target,
  rel,
  download,
  component,
  sx,
  className,
  ref,
  tooltip: tooltipProp,
  shortcut,
  disabledReason,
  loading = false,
  startIcon,
  disabled,
  ...props
}: EditorButtonProps) {
  const { t } = useTranslation();
  const showReason = Boolean(disabled && !loading && disabledReason);
  const tooltip = showReason ? disabledReason : tooltipProp;
  const theme = useTheme();
  const scope = useEditorScope();

  const fontSize =
    size === "large"
      ? theme.fontSizeNormal
      : scope === "inspector"
        ? theme.fontSizeSmall
        : theme.fontSizeSmaller;
  const densityHeight =
    density === "compact" ? CONTROL.height.xs : CONTROL.height.sm;
  const sizeHeights = {
    small: CONTROL.height.sm,
    medium: CONTROL.height.md,
    large: CONTROL.height.lg
  } as const;
  const height = size ? sizeHeights[size] : densityHeight;
  const paddingX =
    density === "compact" ? CONTROL.paddingX.compact : CONTROL.paddingX.normal;

  const button = (
    <Button
      ref={ref}
      size={size ?? "small"}
      color={tone ?? color}
      className={cn(editorClassNames.nodrag, className)}
      {...(component
        ? { component, href, target, rel, download }
        : href
          ? { href, target, rel, download, component: "a" as const }
          : {})}
      sx={[
        {
          fontSize,
          height,
          minWidth: "auto",
          padding: `${getSpacingPx(SPACING.xs)} ${paddingX}px`,
          borderRadius: BORDER_RADIUS.md,
          textTransform: "none"
        },
        ...(Array.isArray(sx) ? sx : [sx])
      ]}
      {...props}
      startIcon={loading ? <ButtonSpinner size={size ?? "small"} /> : startIcon}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-label={
        props["aria-label"] ??
        (!props.children
          ? t("i18n-next60.editorUi.button.editorButton")
          : undefined)
      }
    />
  );

  if (!tooltip) {
    return button;
  }
  return (
    <Tooltip title={tooltip} shortcut={showReason ? undefined : shortcut} describeChild>
      <span
        className={cn(
          "nt-editor-button-tooltip-wrap",
          props.fullWidth && "nt-editor-button-tooltip-wrap--full-width"
        )}
      >
        {button}
      </span>
    </Tooltip>
  );
}

/**
 * A styled Button for use in node properties and editor UI.
 * Applies editor tokens for consistent styling and maintains nodrag behavior.
 *
 * @example
 * <EditorButton
 *   onClick={handleClick}
 *   density="compact"
 * >
 *   Click me
 * </EditorButton>
 */
export function EditorButton(allProps: EditorButtonProps) {
  const {
    density = "compact",
    tone,
    color,
    variant = "text",
    size,
    href,
    target,
    rel,
    download,
    component,
    sx,
    className,
    style,
    ref,
    tooltip: tooltipProp,
    shortcut,
    disabledReason,
    loading = false,
    startIcon,
    endIcon,
    disabled,
    fullWidth = false,
    type,
    children,
    classes,
    // MUI Button / ButtonBase props stripped on semantic fast path
    disableElevation: _disableElevation,
    disableFocusRipple: _disableFocusRipple,
    disableRipple: _disableRipple,
    disableTouchRipple: _disableTouchRipple,
    centerRipple: _centerRipple,
    focusRipple: _focusRipple,
    TouchRippleProps: _touchRippleProps,
    touchRippleRef: _touchRippleRef,
    focusVisibleClassName: _focusVisibleClassName,
    action: _action,
    LinkComponent: _linkComponent,
    onFocusVisible: _onFocusVisible,
    loadingIndicator: _loadingIndicator,
    loadingPosition: _loadingPosition,
    ...rest
  } = allProps;

  const { t } = useTranslation();
  const scope = useEditorScope();

  const needsMuiFallback =
    sx !== undefined ||
    hasEmotionClassName(className) ||
    classes !== undefined;

  if (needsMuiFallback) {
    return <EditorButtonMuiFallback {...allProps} />;
  }

  const showReason = Boolean(disabled && !loading && disabledReason);
  const tooltip = showReason ? disabledReason : tooltipProp;
  const resolvedColor: EditorButtonTone = tone ?? color ?? "primary";
  const isDisabled = Boolean(disabled || loading);
  const resolvedStartIcon = loading ? (
    <ButtonSpinner size={size ?? "small"} />
  ) : (
    startIcon
  );
  const ariaLabel =
    rest["aria-label"] ??
    (!children ? t("i18n-next60.editorUi.button.editorButton") : undefined);

  const Component: React.ElementType = component ?? (href ? "a" : "button");
  const isNativeButton = Component === "button";

  const dynamicVars: EditorButtonCssVars = {};
  if (
    variant === "contained" &&
    resolvedColor !== "primary" &&
    resolvedColor !== "inherit"
  ) {
    dynamicVars["--nt-editor-btn-contrast"] =
      `var(--palette-${resolvedColor}-contrastText, var(--nt-color-primary-contrast))`;
  }
  const mergedStyle =
    Object.keys(dynamicVars).length > 0
      ? { ...dynamicVars, ...style }
      : style;

  const elementProps: Record<string, unknown> = {
    ref,
    className: cn(
      "nt-editor-button",
      `nt-editor-button--${variant}`,
      `nt-editor-button--color-${resolvedColor}`,
      density === "normal" && "nt-editor-button--density-normal",
      scope === "inspector" && "nt-editor-button--scope-inspector",
      size && `nt-editor-button--size-${size}`,
      fullWidth && "nt-editor-button--full-width",
      isDisabled && "nt-editor-button--disabled",
      editorClassNames.nodrag,
      className
    ),
    style: mergedStyle,
    "aria-busy": loading || undefined,
    "aria-label": ariaLabel,
    ...rest
  };

  if (isNativeButton) {
    elementProps.type = type ?? "button";
    elementProps.disabled = isDisabled;
  } else {
    if (href !== undefined) elementProps.href = href;
    if (target !== undefined) elementProps.target = target;
    if (rel !== undefined) elementProps.rel = rel;
    if (download !== undefined) elementProps.download = download;
    if (isDisabled) {
      elementProps["aria-disabled"] = "true";
      elementProps.tabIndex = -1;
    }
  }

  const button = React.createElement(
    Component,
    elementProps,
    resolvedStartIcon ? (
      <span className="nt-editor-button-start-icon">{resolvedStartIcon}</span>
    ) : null,
    children,
    endIcon ? (
      <span className="nt-editor-button-end-icon">{endIcon}</span>
    ) : null
  );

  if (!tooltip) {
    return button;
  }
  // The wrapper stays mounted whether or not the button is disabled: a
  // disabled button fires no hover events, and swapping the wrapper in and
  // out would remount the button and drop its focus.
  return (
    <Tooltip title={tooltip} shortcut={showReason ? undefined : shortcut} describeChild>
      <span
        className={cn(
          "nt-editor-button-tooltip-wrap",
          fullWidth && "nt-editor-button-tooltip-wrap--full-width"
        )}
      >
        {button}
      </span>
    </Tooltip>
  );
}

export default memo(EditorButton);
