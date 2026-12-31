import React, { useState, useEffect, useRef, memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Label } from "../ui_primitives";
import { ColumnDef } from "../../stores/ApiTypes";
import isEqual from "../../utils/isEqual";
import Column from "./Column";
import "./ColumnsManager.css";

const validDataTypes = ["string", "float", "int", "datetime"];

interface ColumnsManagerProps {
  columns: ColumnDef[];
  onChange: (newColumns: ColumnDef[]) => void;
  /**
   * Replaces `onChange` for deletes, so an owner of positional row data can
   * remove the same index from every row in one write.
   */
  onDeleteColumn?: (index: number) => void;
}

const ColumnsManager: React.FC<ColumnsManagerProps> = ({
  columns,
  onChange,
  onDeleteColumn
}: ColumnsManagerProps) => {
  const { t } = useTranslation();
  const [localColumns, setLocalColumns] = useState(columns);
  // Rows are keyed by position-stable ids, not by name: a name key remounts
  // the row on every keystroke and drops the caret.
  const nextRowIdRef = useRef(0);
  const rowIdsRef = useRef<number[]>([]);
  const rowIds = rowIdsRef.current;
  while (rowIds.length < localColumns.length) {
    rowIds.push(nextRowIdRef.current++);
  }
  rowIds.length = localColumns.length;

  useEffect(() => {
    setLocalColumns(columns);
  }, [columns]);

  const handleNameChange = useCallback((index: number, newName: string) => {
    if (localColumns.some((col, i) => i !== index && col.name === newName)) {
      return;
    }
    const newColumns = localColumns.map((col, i) =>
      i === index ? { ...col, name: newName } : col
    );

    setLocalColumns(newColumns);
    onChange(newColumns);
  }, [localColumns, onChange]);

  const handleDescriptionChange = useCallback((index: number, newDescription: string) => {
    const newColumns = localColumns.map((col, i) =>
      i === index ? { ...col, description: newDescription } : col
    );

    setLocalColumns(newColumns);
    onChange(newColumns);
  }, [localColumns, onChange]);

  const handleDataTypeChange = useCallback((index: number, newType: string) => {
    if (!validDataTypes.includes(newType)) {
      return;
    }
    const validatedType = newType as "string" | "float" | "int" | "datetime";

    const newColumns = localColumns.map((col, i) =>
      i === index ? { ...col, data_type: validatedType } : col
    );

    setLocalColumns(newColumns);
    onChange(newColumns);
  }, [localColumns, onChange]);

  const handleDelete = useCallback((index: number) => {
    const newColumns = localColumns.filter((_, i) => i !== index);

    rowIdsRef.current.splice(index, 1);
    setLocalColumns(newColumns);
    if (onDeleteColumn) {
      onDeleteColumn(index);
    } else {
      onChange(newColumns);
    }
  }, [localColumns, onChange, onDeleteColumn]);

  const deleteHandlers = useMemo(
    () => localColumns.map((_, i) => () => handleDelete(i)),
    [localColumns, handleDelete]
  );

  return (
    <div className="nt-columns-manager">
      <div className="labels">
        <Label className="label-name">{t("i18n-next112.columns.name")}</Label>
        <Label className="label-datatype">{t("i18n-next112.columns.dataType")}</Label>
      </div>
      {localColumns.map((field, index) => (
        <Column
          key={rowIds[index]}
          index={index}
          field={field}
          handleNameChange={handleNameChange}
          handleDataTypeChange={handleDataTypeChange}
          handleDescriptionChange={handleDescriptionChange}
          onDelete={deleteHandlers[index]}
          validDataTypes={validDataTypes}
        />
      ))}
    </div>
  );
};

export default memo(ColumnsManager, isEqual);
