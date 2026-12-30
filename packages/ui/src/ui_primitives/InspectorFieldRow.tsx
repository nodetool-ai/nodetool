import type { ReactNode } from "react";

import { joinClassNames } from "./Box.js";
import { FlexRow } from "./FlexRow.js";
import { Label } from "./Label.js";
import { SPACING } from "./spacing.js";

export interface InspectorFieldRowProps {
  label: ReactNode;
  children: ReactNode;
  htmlFor?: string;
  layout?: "grid" | "inline";
}

/** Aligned label and control row for document inspectors. */
export function InspectorFieldRow({ label, children, htmlFor, layout = "grid" }: InspectorFieldRowProps) {
  const inline = layout === "inline";
  return (
    <div
      className={joinClassNames(
        "nt-inspector-field-row",
        inline ? "nt-inspector-field-row--inline" : "nt-inspector-field-row--grid"
      )}
    >
      <Label
        component={htmlFor ? "label" : "span"}
        htmlFor={htmlFor}
        className={joinClassNames(
          "nt-inspector-field-row__label",
          inline && "nt-inspector-field-row__label--inline"
        )}
      >
        {label}
      </Label>
      <FlexRow
        gap={inline ? SPACING.xs : SPACING.sm}
        justify={inline ? "flex-end" : "flex-start"}
        className={joinClassNames(
          "nt-inspector-field-row__control",
          inline && "nt-inspector-field-row__control--inline"
        )}
      >
        {children}
      </FlexRow>
    </div>
  );
}
