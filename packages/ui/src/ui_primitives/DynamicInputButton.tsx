/**
 * DynamicInputButton
 *
 * Bottom-left "+ Add another X" action used by ContentCardBody and
 * editing-node bodies that opt into `editableDynamicInputs`. Pure
 * presentational primitive styled via `@layer nt.components`.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { AddOutlinedIcon } from "../icons.js";
import { editorClassNames, cn } from "../editor_ui/editorUtils.js";

export interface DynamicInputButtonProps {
  /**
   * Full label override. When set, takes precedence over `itemLabel`.
   * @example "Add variable"
   */
  label?: string;
  /**
   * Type of input being added — fills the template
   * "+ Add another {itemLabel}". Ignored if `label` is set.
   * @default "input"
   */
  itemLabel?: string;
  /** Click handler */
  onAdd: () => void;
  /** Disabled state */
  disabled?: boolean;
  className?: string;
}

const DynamicInputButtonInner: React.FC<DynamicInputButtonProps> = ({
  label,
  itemLabel,
  onAdd,
  disabled = false,
  className
}) => {
  const { t } = useTranslation();
  const resolvedItemLabel = itemLabel ?? t("i18n-next103.dynamicInputButton.defaultItem");
  const text = label ?? t("i18n-next103.dynamicInputButton.addAnother", { itemLabel: resolvedItemLabel });

  return (
    <button
      type="button"
      className={cn(
        "nt-dynamic-input-btn",
        "dynamic-input-button",
        editorClassNames.nodrag,
        className
      )}
      onClick={onAdd}
      disabled={disabled}
      aria-label={text}
    >
      <span className="nt-dynamic-input-btn-icon">
        <AddOutlinedIcon />
      </span>
      {text}
    </button>
  );
};

export const DynamicInputButton = memo(DynamicInputButtonInner);
DynamicInputButton.displayName = "DynamicInputButton";

export default DynamicInputButton;
