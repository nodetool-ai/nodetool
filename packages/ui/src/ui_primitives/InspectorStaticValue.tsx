import { memo } from "react";

export interface InspectorStaticValueProps {
  /** The value shown; also its native tooltip, since long values truncate. */
  value: string;
}

/**
 * Read-only mono value for an `InspectorFieldRow` that displays but does not
 * edit, such as a type or an id.
 *
 * @example
 * <InspectorFieldRow label="Type"><InspectorStaticValue value="video" /></InspectorFieldRow>
 */
export const InspectorStaticValue = memo(function InspectorStaticValue({
  value
}: InspectorStaticValueProps) {
  return (
    <span
      className="nt-inspector-static-value inspector-static-value"
      title={value}
    >
      {value}
    </span>
  );
});
