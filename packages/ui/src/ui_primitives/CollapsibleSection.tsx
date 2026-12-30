/**
 * CollapsibleSection Component
 *
 * An expandable/collapsible content area built on `@base-ui/react/collapsible`
 * with a toggle header pattern, keyboard activation, smooth height animation,
 * and `prefers-reduced-motion: reduce` support.
 */

import React, { forwardRef, memo, useCallback } from "react";
import { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import { Box as MuiBox, type BoxProps } from "@mui/material";
import { ExpandMoreIcon } from "../icons.js";
import {
  type CssVarStyle,
  hasEmotionClassName,
  hasMuiSystemProps,
  joinClassNames
} from "./Box.js";

export interface CollapsibleSectionProps
  extends Omit<BoxProps, "title" | "onToggle"> {
  /** Section title or header content */
  title: React.ReactNode;
  /** Controlled open state (omit for uncontrolled) */
  open?: boolean;
  /** Default open state for uncontrolled usage */
  defaultOpen?: boolean;
  /** Callback when open state changes */
  onToggle?: (open: boolean) => void;
  /** Alias for `onToggle` matching Base UI Collapsible convention */
  onOpenChange?: (open: boolean) => void;
  /** Animation duration in ms */
  timeout?: number;
  /** Hide the expand/collapse icon */
  hideIcon?: boolean;
  /** Compact mode with less padding */
  compact?: boolean;
  /**
   * Where the fold chevron sits. `end` keeps the title on the content edge,
   * so it lines up with the labels below it in a dense panel.
   */
  iconPosition?: "start" | "end";
  /**
   * Unmount children while collapsed instead of keeping them in the DOM.
   * Defaults to false so existing consumers that rely on folded content
   * staying mounted are unaffected.
   */
  unmountOnExit?: boolean;
}

/**
 * CollapsibleSection - Expandable/collapsible content area
 *
 * @example
 * // Uncontrolled (manages its own state)
 * <CollapsibleSection title="Advanced Settings" defaultOpen={false}>
 *   <TextInput label="API Key" />
 * </CollapsibleSection>
 *
 * @example
 * // Controlled
 * <CollapsibleSection title="Details" open={isOpen} onToggle={setIsOpen}>
 *   <Text>Detail content</Text>
 * </CollapsibleSection>
 *
 * @example
 * // Compact with custom title
 * <CollapsibleSection
 *   title={<SectionHeader title="I/O Info" size="small" />}
 *   compact
 *   defaultOpen
 * >
 *   {children}
 * </CollapsibleSection>
 */
const CollapsibleSectionInternal = forwardRef<
  HTMLDivElement,
  CollapsibleSectionProps
>(
  (
    {
      title,
      open: controlledOpen,
      defaultOpen = true,
      onToggle,
      onOpenChange,
      timeout = 200,
      hideIcon = false,
      compact = false,
      iconPosition = "start",
      unmountOnExit = false,
      className,
      style,
      sx,
      children,
      component: _component,
      ...rest
    },
    ref
  ) => {
    const handleOpenChange = useCallback(
      (nextOpen: boolean) => {
        onToggle?.(nextOpen);
        onOpenChange?.(nextOpen);
      },
      [onToggle, onOpenChange]
    );

    const panelStyle: CssVarStyle = {
      "--nt-collapse-height": "var(--collapsible-panel-height)",
      "--nt-collapse-width": "var(--collapsible-panel-width)",
      "--nt-collapse-duration": `${timeout}ms`
    };

    const icon = (
      <span
        className={joinClassNames(
          "nt-collapsible__icon",
          compact && "nt-collapsible__icon--compact"
        )}
        aria-hidden="true"
      >
        <ExpandMoreIcon tone="muted" size="inherit" />
      </span>
    );

    const needsMuiRoot =
      sx !== undefined ||
      hasEmotionClassName(className) ||
      hasMuiSystemProps(rest as Record<string, unknown>);

    return (
      <BaseCollapsible.Root
        ref={ref}
        open={controlledOpen}
        defaultOpen={defaultOpen}
        onOpenChange={handleOpenChange}
        className={joinClassNames(
          "nt-collapsible",
          compact && "nt-collapsible--compact",
          className
        )}
        style={style}
        render={needsMuiRoot ? <MuiBox sx={sx} /> : undefined}
        {...rest}
      >
        {/* Non-native trigger div avoids nested <button> when title embeds action buttons (e.g. InspectorSectionTitle). */}
        <BaseCollapsible.Trigger
          nativeButton={false}
          render={<div />}
          className={joinClassNames(
            "nt-collapsible__trigger",
            compact && "nt-collapsible__trigger--compact"
          )}
        >
          {!hideIcon && iconPosition === "start" && icon}
          <span className="nt-collapsible__title">{title}</span>
          {!hideIcon && iconPosition === "end" && icon}
        </BaseCollapsible.Trigger>
        <BaseCollapsible.Panel
          keepMounted={!unmountOnExit}
          className="nt-collapse__panel nt-collapsible__panel"
          style={panelStyle}
        >
          <div className="nt-collapse__content">{children}</div>
        </BaseCollapsible.Panel>
      </BaseCollapsible.Root>
    );
  }
);

CollapsibleSectionInternal.displayName = "CollapsibleSection";

export const CollapsibleSection = memo(CollapsibleSectionInternal);
