import { memo, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckRoundedIcon } from "../icons.js";

import { joinClassNames } from "./Box.js";
import { CollapsibleSection } from "./CollapsibleSection.js";
import { FlexColumn } from "./FlexColumn.js";
import { Tooltip } from "./Tooltip.js";
import { SPACING } from "./spacing.js";

export interface InspectorSectionAction {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

export interface InspectorSectionTitleProps {
  title: string;
  icon?: ReactNode;
  /**
   * Activation checkbox before the title: checking it toggles the section's
   * effect without expanding the fold. The title dims while unchecked.
   */
  checked?: boolean;
  onCheckedChange?: (next: boolean) => void;
  checkboxDisabled?: boolean;
  /**
   * Passive trailing readout, such as the current value the section edits
   * (a hex colour). Drawn in mono caption, not uppercased, before `action`.
   */
  meta?: ReactNode;
  /** Trailing action, such as reset to defaults. Half strength until hovered. */
  action?: InspectorSectionAction;
}

// The CollapsibleSection header toggles the fold on click and on Enter or
// Space, so controls inside the title stop those events from bubbling.
const stopKeyToggle = (event: KeyboardEvent) => {
  if (event.key === "Enter" || event.key === " ") {
    event.stopPropagation();
  }
};

/** Group label for a collapsible section in a properties panel. */
export const InspectorSectionTitle = memo(function InspectorSectionTitle({
  title, icon, checked, onCheckedChange, checkboxDisabled, meta, action
}: InspectorSectionTitleProps) {
  const { t } = useTranslation();
  const hasCheckbox = onCheckedChange !== undefined;
  return (
    <span
      className={joinClassNames(
        "nt-inspector-section-title",
        hasCheckbox && !checked && "nt-inspector-section-title--dimmed"
      )}
    >
      {hasCheckbox && (
        <button
          type="button"
          role="checkbox"
          aria-checked={!!checked}
          aria-label={t("i18n-next103.inspectorSection.enabled", { title })}
          disabled={checkboxDisabled}
          className={joinClassNames(
            "nt-inspector-section__checkbox",
            Boolean(checked) && "nt-inspector-section__checkbox--checked"
          )}
          onClick={(event) => {
            event.stopPropagation();
            onCheckedChange(!checked);
          }}
          onKeyDown={stopKeyToggle}
        >
          {checked && <CheckRoundedIcon />}
        </button>
      )}
      {icon && <span className="nt-inspector-section__icon">{icon}</span>}
      <span className="nt-inspector-section__text">{title}</span>
      <span className="nt-inspector-section__spacer" />
      {meta !== undefined && meta !== null && (
        <span
          className="nt-inspector-section__meta inspector-section-meta"
          style={{ textTransform: "none" }}
        >
          {meta}
        </span>
      )}
      {action && (
        <Tooltip title={action.label}>
          {/* The span keeps the tooltip working while the button is disabled. */}
          <span className="nt-inspector-section__action-wrap">
            <button
              type="button"
              className="nt-inspector-section__action inspector-section-action"
              aria-label={action.label}
              disabled={action.disabled}
              onClick={(event) => {
                event.stopPropagation();
                action.onClick();
              }}
              onKeyDown={stopKeyToggle}
            >
              {action.icon}
            </button>
          </span>
        </Tooltip>
      )}
    </span>
  );
});

export interface InspectorSectionProps extends InspectorSectionTitleProps {
  children: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  unmountOnExit?: boolean;
  /** Draw the divider above the section. Off for the first section in a panel. */
  divider?: boolean;
  className?: string;
}

/**
 * Collapsible group of rows in a properties panel: a divider, the shared
 * group label, and a body of rows aligned with the label.
 */
export const InspectorSection = memo(function InspectorSection({
  children, open, defaultOpen = true, onToggle, unmountOnExit, divider = true, className, ...titleProps
}: InspectorSectionProps) {
  return (
    <CollapsibleSection
      className={joinClassNames(
        "nt-inspector-section",
        divider && "nt-inspector-section--divided",
        className
      )}
      title={<InspectorSectionTitle {...titleProps} />}
      open={open}
      defaultOpen={defaultOpen}
      onToggle={onToggle}
      unmountOnExit={unmountOnExit}
      compact
    >
      <FlexColumn fullWidth gap={SPACING.xs} className="nt-inspector-section__body">
        {children}
      </FlexColumn>
    </CollapsibleSection>
  );
});
