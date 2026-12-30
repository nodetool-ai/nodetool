/** @jsxImportSource @emotion/react */
/**
 * EditorButton
 *
 * A Button primitive for editor/node UI that applies consistent styling
 * via sx and maintains nodrag behavior.
 *
 * Accepts semantic props for state-based styling:
 * - `density`: Controls compact vs normal sizing
 * - `loading`: The button's action is waiting on a response
 */

import { memo, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Button, ButtonProps } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { useEditorScope } from "./EditorUiContext.js";
import { editorClassNames, cn } from "./editorUtils.js";

import { ButtonSpinner } from "../ui_primitives/ButtonSpinner.js";
import {
  BORDER_RADIUS,
  CONTROL,
  getSpacingPx,
  SPACING,
  Tooltip
} from "../ui_primitives/index.js";
export interface EditorButtonProps extends Omit<ButtonProps, "size"> {
  /**
   * Density variant
   */
  density?: "compact" | "normal";
  /**
   * MUI button size. When provided, overrides the density-based height.
   */
  size?: "small" | "medium" | "large";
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
export function EditorButton({
  density = "compact",
  size,
  href,
  target,
  rel,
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

  // A large button is a page-level action (setup flow, error screens), so it
  // carries body text. Smaller buttons follow the editor scope.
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
      className={cn(editorClassNames.nodrag, className)}
      {...(href ? { href, target, rel, component: "a" as const } : {})}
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
  // The wrapper stays mounted whether or not the button is disabled: a
  // disabled button fires no hover events, and swapping the wrapper in and
  // out would remount the button and drop its focus.
  return (
    <Tooltip title={tooltip} shortcut={showReason ? undefined : shortcut} describeChild>
      <span
        style={
          props.fullWidth
            ? { display: "flex", width: "100%" }
            : { display: "inline-flex" }
        }
      >
        {button}
      </span>
    </Tooltip>
  );
}

export default memo(EditorButton);
