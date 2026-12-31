import { memo } from "react";

import { joinClassNames } from "./Box.js";
import { SelectField, type SelectOption } from "./SelectField.js";

export interface InspectorSelectProps {
  label: string;
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  grow?: boolean;
}

/** Compact select shared by document inspectors. */
export const InspectorSelect = memo(function InspectorSelect({
  label, value, options, onChange, disabled, grow
}: InspectorSelectProps) {
  return (
    <div
      className={joinClassNames(
        "nt-inspector-select",
        grow && "nt-inspector-select--grow"
      )}
    >
      <SelectField
        label={label}
        hideLabel
        size="small"
        appearance="inspector"
        value={value}
        options={options}
        onChange={onChange}
        disabled={disabled}
      />
    </div>
  );
});
