
import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { PropertyProps } from "../node/PropertyInput";
import { ColumnDef } from "../../stores/ApiTypes";
import ColumnsManager from "../node/ColumnsManager";
import { EditorButton, ButtonGroup } from "../ui_primitives";
// icons
import { TableRowsIcon } from "@nodetool-ai/ui/icons";
import isEqual from "../../utils/isEqual";
import "./RecordTypeProperty.css";

const RecordTypeProperty = ({ value, onChange }: PropertyProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next47" });
  if (value === undefined) {
    value = {
      columns: [],
      data: []
    };
  }
  const onChangeColumns = useCallback(
    (columns: ColumnDef[]) => {
      onChange({
        type: "record_type",
        ...value,
        columns
      });
    },
    [value, onChange]
  );

  const addColumn = useCallback(() => {
    const columns: ColumnDef[] = value.columns || [];
    const existingNames = new Set(columns.map((col) => col.name));
    let newColumnName = "Column 1";
    let counter = 1;
    while (existingNames.has(newColumnName)) {
      newColumnName = `Column ${counter}`;
      counter++;
    }
    const newColumn: ColumnDef = {
      name: newColumnName,
      data_type: "string",
      description: ""
    };
    onChange({
      type: "record_type",
      ...value,
      columns: [...columns, newColumn]
    });
  }, [onChange, value]);

  return (
    <div className="nt-web-record-type-property-1c9901-styles">
      <ButtonGroup className="button-group">
        <EditorButton onClick={addColumn}>
          <TableRowsIcon className="add-column-icon" /> {t("record.addColumn")}
        </EditorButton>
      </ButtonGroup>
      <ColumnsManager
        columns={value.columns || []}
        onChange={onChangeColumns}
              />
    </div>
  );
};

export default memo(RecordTypeProperty, isEqual);
