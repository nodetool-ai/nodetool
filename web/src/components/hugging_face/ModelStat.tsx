import React, { memo } from "react";
import { Caption, FlexColumn, FlexRow, Text, SPACING } from "../ui_primitives";
import "./ModelStat.css";

export interface ModelStatProps {
  label: string;
  value: string;
  icon?: React.ReactNode;
  /** Draw the value in the primary color — for the one number that matters. */
  highlight?: boolean;
}

/** One number plus its caption, as used by the model manager's cards. */
export const ModelStat: React.FC<ModelStatProps> = memo(
  ({ label, value, icon, highlight = false }) => {
    return (
      <FlexColumn align="flex-start" gap={SPACING.micro} className="nt-web-model-stat-bd4cce-sx-1">
        <FlexRow align="center" gap={SPACING.xs}>
          {icon}
          <Text
            size="big"
            weight={600}
            className={
              highlight
                ? "nt-web-model-stat-bd4cce-sx-2 nt-web-model-stat-bd4cce-sx-2--highlight"
                : "nt-web-model-stat-bd4cce-sx-2"
            }
          >
            {value}
          </Text>
        </FlexRow>
        <Caption className="nt-web-model-stat-bd4cce-sx-3">{label}</Caption>
      </FlexColumn>
    );
  }
);

ModelStat.displayName = "ModelStat";
