/**
 * HoverActionGroup Component
 *
 * A container whose children fade in on hover of a configurable ancestor.
 * Replaces the inline `<style>{...}</style>` + `opacity: 0 → 1` transition
 * recipe used in list items, cards, and row-level action toolbars.
 *
 * Renders a semantic `<div>` styled via `@layer nt.components`. When
 * `triggerSelector` is provided, registers a lightweight scoped CSS rule in
 * `@layer nt.components` so arbitrary ancestor hover selectors reveal the group.
 */

import React, { memo, useEffect, useId, useMemo } from "react";
import { cn } from "../editor_ui/editorUtils.js";
import { getSpacingPx } from "./spacing.js";
import type { CssVarStyle } from "./Box.js";

export interface HoverActionGroupProps
  extends React.HTMLAttributes<HTMLDivElement> {
  /**
   * Selector for the ancestor whose `:hover` reveals the group, e.g.
   * ".version-list-item:hover". When omitted, reveal triggers on the
   * immediate parent's `:hover`.
   */
  triggerSelector?: string;
  /** Gap between action items (theme spacing units). Default: 0.5 */
  gap?: number;
  /** Transition duration in ms. Default: 150 */
  transitionMs?: number;
  /** Always show regardless of hover (useful for pinned/active states). */
  alwaysVisible?: boolean;
  /** Keep revealed while focus is within the group. Default: true */
  revealOnFocusWithin?: boolean;
}

const triggerRuleCounts = new Map<string, number>();

function syncTriggerStyleElement(): void {
  if (typeof document === "undefined") {
    return;
  }
  const existing = document.head.querySelector<HTMLStyleElement>(
    "style[data-nt-hover-action-triggers]"
  );
  if (triggerRuleCounts.size === 0) {
    existing?.remove();
    return;
  }
  const styleEl = existing ?? document.createElement("style");
  if (!existing) {
    styleEl.setAttribute("data-nt-hover-action-triggers", "");
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = `@layer nt.components { ${Array.from(triggerRuleCounts.keys()).join(" ")} }`;
}

function retainTriggerRule(rule: string): () => void {
  triggerRuleCounts.set(rule, (triggerRuleCounts.get(rule) ?? 0) + 1);
  syncTriggerStyleElement();
  return () => {
    const next = (triggerRuleCounts.get(rule) ?? 1) - 1;
    if (next <= 0) {
      triggerRuleCounts.delete(rule);
    } else {
      triggerRuleCounts.set(rule, next);
    }
    syncTriggerStyleElement();
  };
}

/**
 * HoverActionGroup - Actions revealed on ancestor hover
 *
 * @example
 * <ListItem>
 *   <ListItemText primary="…" />
 *   <HoverActionGroup>
 *     <EditButton />
 *     <DeleteButton />
 *   </HoverActionGroup>
 * </ListItem>
 */
export const HoverActionGroup: React.FC<HoverActionGroupProps> = memo(
  function HoverActionGroup(allProps) {
    const {
      triggerSelector,
      gap = 0.5,
      transitionMs = 150,
      alwaysVisible = false,
      revealOnFocusWithin = true,
      className,
      style,
      children,
      ...rest
    } = allProps;

    const rawId = useId();
    const triggerScopeClass = useMemo(
      () =>
        triggerSelector !== undefined
          ? `nt-hag-t-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`
          : undefined,
      [triggerSelector, rawId]
    );

    useEffect(() => {
      if (!triggerSelector || !triggerScopeClass || alwaysVisible) {
        return;
      }
      const rule = `${triggerSelector} .${triggerScopeClass} { opacity: 1; }`;
      return retainTriggerRule(rule);
    }, [triggerSelector, triggerScopeClass, alwaysVisible]);

    const dynamicStyle: CssVarStyle = {};
    if (gap !== 0.5) {
      dynamicStyle["--nt-hag-gap"] = getSpacingPx(gap);
    }
    if (transitionMs !== 150) {
      dynamicStyle["--nt-hag-duration"] = `${transitionMs}ms`;
    }

    const mergedStyle =
      Object.keys(dynamicStyle).length > 0
        ? { ...dynamicStyle, ...style }
        : style;

    return (
      <div
        className={cn(
          "nt-hover-action-group",
          triggerScopeClass,
          alwaysVisible && "nt-hover-action-group--always-visible",
          !alwaysVisible &&
            revealOnFocusWithin &&
            "nt-hover-action-group--reveal-focus",
          className
        )}
        style={mergedStyle}
        {...rest}
      >
        {children}
      </div>
    );
  }
);

HoverActionGroup.displayName = "HoverActionGroup";
