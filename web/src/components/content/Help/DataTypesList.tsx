import { useTheme } from "@mui/material/styles";
import { type SyntheticEvent } from "react";

import {
  Caption,
  CollapsibleSection,
  FlexColumn,
  FlexRow,
  Text,
  SPACING,
  getSpacingPx
} from "../../ui_primitives";
import { DataType } from "../../../config/data_types";
import { IconForType } from "../../../config/IconForType";
import "./DataTypesList.css";

interface DataTypesListProps {
  title: string;
  dataTypes: DataType[];
  expanded: boolean;
  onChange: (event: SyntheticEvent, isExpanded: boolean) => void;
}

const DataTypesList = ({
  title,
  dataTypes,
  expanded,
  onChange
}: DataTypesListProps) => {
  const theme = useTheme();

  return (
    <div className="datatypes nt-web-data-types-list-9d24e9-css-styles">
      <CollapsibleSection
        title={
          <Text size="small" color="secondary">
            {title}
          </Text>
        }
        open={expanded}
        onToggle={(nextExpanded) => {
          onChange({} as SyntheticEvent, nextExpanded);
        }}
        compact
      >
        <FlexColumn className="datatype-list nt-web-data-types-list-9d24e9-sx-1">
          {dataTypes.map((type) => (
            <FlexRow
              key={type.value}
              className="help-item datatype"
              gap={1}
              align="flex-start"
              fullWidth
            >
              <IconForType
                iconName={type.value}
                containerStyle={{
                  fill: type.textColor,
                  width: "50px",
                  height: "50px"
                }}
                bgStyle={{
                  backgroundColor: type.color,
                  width: "50px",
                  height: "50px",
                  color: type.textColor,
                  padding: getSpacingPx(SPACING.md)
                }}
              />
              <FlexColumn
                gap={0}
                sx={{ color: theme.vars.palette.text.primary }} className="nt-web-data-types-list-9d24e9-sx-2"
              >
                {type.namespace && (
                  <Caption color="secondary" className="nt-web-data-types-list-9d24e9-sx-3">
                    {type.namespace}
                  </Caption>
                )}
                <Text size="small" className="nt-web-data-types-list-9d24e9-sx-3">
                  {type.name}
                </Text>
              </FlexColumn>
              <Text
                size="small"
                sx={{ color: theme.vars.palette.text.secondary }} className="nt-web-data-types-list-9d24e9-sx-4"
              >
                {type.description}
              </Text>
            </FlexRow>
          ))}
        </FlexColumn>
      </CollapsibleSection>
    </div>
  );
};

export default DataTypesList;
