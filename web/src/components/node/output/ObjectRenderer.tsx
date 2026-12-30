import React, { memo } from "react";
import { Text, Box } from "../../ui_primitives";
import isEqual from "../../../utils/isEqual";
import "./ObjectRenderer.css";

interface ObjectRendererProps {
  value: Record<string, unknown>;
  renderValue: (value: unknown, key: string) => React.ReactNode;
}

const ObjectRenderer: React.FC<ObjectRendererProps> = ({
  value,
  renderValue
}) => {
  const entries = Object.entries(value);

  if (entries.length === 0) {
    return null;
  }

  // For single-key objects, render the value directly without the wrapper
  if (entries.length === 1) {
    const [key, val] = entries[0];
    return <>{renderValue(val, key)}</>;
  }

  return (
    <Box className="object-renderer nodrag nt-web-object-renderer-fb8b80-object-styles">
      {entries.map(([key, val]) => (
        <Box key={key} className="object-entry">
          <Text className="object-key" component="span">
            {key.replace(/_/g, " ")}
          </Text>
          <Box className="object-value">{renderValue(val, key)}</Box>
        </Box>
      ))}
    </Box>
  );
};

export default memo(ObjectRenderer, isEqual);
