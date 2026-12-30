import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ToolbarIconButton } from "../../ui_primitives";
import { OpenInFullIcon } from "@nodetool-ai/ui/icons";
import isEqual from "../../../utils/isEqual";

import { DataframeRef, ColumnDef } from "../../../stores/ApiTypes";
import DataTable from "../DataTable/DataTable";
import DataframeEditorModal from "../../properties/DataframeEditorModal";
import { isNumber } from "../../../utils/typePredicates";
import "./DataframeRenderer.css";

interface DataframeRendererProps {
  dataframe: DataframeRef;
}

const inferColumnType = (
  rows: Array<Record<string, unknown>>,
  name: string
): string => {
  let sawNumber = false;
  let sawFloat = false;
  for (const row of rows) {
    const value = row?.[name];
    if (value == null || value === "") continue;
    if (isNumber(value)) {
      sawNumber = true;
      if (!Number.isInteger(value)) sawFloat = true;
      continue;
    }
    return "object";
  }
  if (!sawNumber) return "object";
  return sawFloat ? "float" : "int";
};

// The data nodes (@nodetool-ai/data-nodes) emit dataframes as { rows: [...] }
// rather than the canonical { columns, data } matrix that DataTable renders.
// Normalize row-records into the matrix form so those node outputs display
// instead of showing an empty table.
const normalizeDataframe = (dataframe: DataframeRef): DataframeRef => {
  if (dataframe.data && dataframe.data.length > 0) return dataframe;
  const rows = (
    dataframe as DataframeRef & { rows?: Array<Record<string, unknown>> }
  ).rows;
  if (!Array.isArray(rows) || rows.length === 0) return dataframe;

  const hasColumns = !!dataframe.columns && dataframe.columns.length > 0;
  let names: string[];
  if (hasColumns) {
    names = dataframe.columns!.map((column) => column.name);
  } else {
    const keysSet = new Set<string>();
    for (const row of rows) {
      if (!row) continue;
      for (const key of Object.keys(row)) {
        keysSet.add(key);
      }
    }
    names = Array.from(keysSet);
  }
  const columns: ColumnDef[] = hasColumns
    ? dataframe.columns!
    : names.map((name) => ({ name, data_type: inferColumnType(rows, name) }));
  const data = rows.map((row) => names.map((name) => row?.[name] ?? null));
  return { ...dataframe, columns, data };
};

const DataframeRenderer: React.FC<DataframeRendererProps> = ({ dataframe }) => {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(false);
  const normalized = useMemo(
    () => normalizeDataframe(dataframe),
    [dataframe]
  );

  const toggleExpand = useCallback(() => {
    setIsExpanded((prev) => {
      const next = !prev;
      if (next) {
        // Notify other dataframe modals to close
        window.dispatchEvent(new Event("close-dataframe-editor-modal"));
      }
      return next;
    });
  }, []);

  const handleChange = useCallback(() => {
    // Read-only renderer: output values are never edited here.
  }, []);

  return (
    <div className="nt-dataframe-renderer dataframe-renderer">
      <div className="dataframe-action-buttons">
        <ToolbarIconButton
          title={t("i18n-next37.dataframeRenderer.openInFullView")}
          size="small"
          onClick={toggleExpand}
        >
          <OpenInFullIcon />
        </ToolbarIconButton>
      </div>
      <DataTable dataframe={normalized} editable={false} />
      {isExpanded && (
        <DataframeEditorModal
          value={normalized}
          onChange={handleChange}
          onClose={toggleExpand}
          propertyName={t("i18n-next37.dataframeRenderer.dataFrame")}
          propertyDescription={t(
            "i18n-next37.dataframeRenderer.readOnlyOutputDescription"
          )}
          readOnly={true}
        />
      )}
    </div>
  );
};

export default memo(DataframeRenderer, isEqual);
