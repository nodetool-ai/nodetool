import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Autocomplete, Chip, Box, NodeTextField } from "../ui_primitives";
import PropertyLabel from "../node/PropertyLabel";
import { PropertyProps } from "../node/PropertyInput";
import isEqual from "../../utils/isEqual";
import "./StringListProperty.css";

const StringListProperty = (props: PropertyProps<string[]>) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next40" });
  const id = `string-list-${props.property.name}-${props.propertyIndex}`;
  const strings = props.value || [];

  const onChange = useCallback(
    (newValues: string[]) => {
      props.onChange(newValues);
    },
    [props]
  );

  return (
    <Box className="nt-string-list-property">
      <PropertyLabel
        name={props.property.name}
        description={props.property.description}
        id={id}
      />
      <Autocomplete
        id={id}
        multiple
        freeSolo
        autoSelect
        size="small"
        options={[]}
        value={strings}
        onChange={(_, newValue) => onChange(newValue)}
        renderTags={(value: readonly string[], getTagProps) =>
          value.map((option: string, index: number) => (
            <Chip
              compact
              label={option}
              {...getTagProps({ index })}
              key={option}
            />
          ))
        }
        renderInput={(params) => (
          <NodeTextField
            {...params}
            fullWidth
            placeholder={strings.length === 0 ? t("stringList.enterValues") : ""}
            className="nt-string-list-textfield"
          />
        )}
        className="nodrag nt-string-list-autocomplete"
      />
    </Box>
  );
};

export default memo(StringListProperty, isEqual);
