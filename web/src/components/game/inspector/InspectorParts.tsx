import type { KeyboardEvent, ReactNode } from "react";
import { AddOutlinedIcon as AddIcon } from "@nodetool-ai/ui/icons";

import { CollapsibleSection, EditorButton, FlexColumn, FlexRow, Label, SPACING, ToolbarIconButton } from "../../ui_primitives";
import "./InspectorParts.css";

// A row action can sit inside a collapsible header, which toggles on click and on Enter or Space.
const stopKeyToggle = (event: KeyboardEvent): void => {
  if (event.key === "Enter" || event.key === " ") event.stopPropagation();
};

interface RowActionProps {
  readonly icon: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
}

/** A 24px icon action aligned to the end of a value row or a group header. */
export function RowAction({ icon, label, onClick, disabled }: RowActionProps) {
  // A disabled button cannot show a tooltip, so it keeps only its accessible name.
  return <ToolbarIconButton icon={icon} tooltip={disabled ? "" : label} ariaLabel={label} disabled={disabled} className="nt-inspector-parts-action" onKeyDown={stopKeyToggle}
    onClick={(event) => { event.stopPropagation(); onClick(); }} />;
}

interface FieldGroupProps {
  readonly title: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}

/** A nested group inside a component section: a folding header with the group name and its actions at the right. */
export function FieldGroup({ title, actions, children }: FieldGroupProps) {
  return <CollapsibleSection compact className="nt-inspector-parts-field-width" title={<FlexRow align="center" gap={SPACING.xs} className="nt-web-inspector-parts-7d9fe3-sx-1">
    <Label component="span" className="nt-web-inspector-parts-7d9fe3-sx-2">{title}</Label>
    {actions}
  </FlexRow>}>
    <FlexColumn gap={SPACING.xs} className="nt-inspector-parts-field-group-body">{children}</FlexColumn>
  </CollapsibleSection>;
}

interface AddButtonProps {
  readonly children: ReactNode;
  readonly onClick: () => void;
  readonly disabled?: boolean;
}

/** A compact text button that adds one item to the group above it, aligned to the label column. */
export function AddButton({ children, onClick, disabled }: AddButtonProps) {
  return <EditorButton variant="text" startIcon={<AddIcon />} className="nt-inspector-parts-add-button" disabled={disabled} onClick={onClick}>{children}</EditorButton>;
}
