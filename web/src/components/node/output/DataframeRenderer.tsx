/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ToolbarIconButton, MOTION, BORDER_RADIUS, Z_INDEX, getSpacingPx, SPACING } from "../../ui_primitives";
import { OpenInFullIcon } from "@nodetool-ai/ui/icons";
import isEqual from "../../../utils/isEqual";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import { DataframeRef, ColumnDef } from "../../../stores/ApiTypes";
import DataTable from "../DataTable/DataTable";
import DataframeEditorModal from "../../properties/DataframeEditorModal";
import { isNumber } from "../../../utils/typePredicates";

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

const styles = (theme: Theme) =>
  css({
    position: "relative",
    width: "100%",
    height: "100%",
    ".dataframe-action-buttons": {
      position: "absolute",
      right: "1.5em",
      top: "4px",
      opacity: 0,
      zIndex: Z_INDEX.dropdown,
      transition: `opacity ${MOTION.normal}`
    },
    "&:hover .dataframe-action-buttons": {
      opacity: 1
    },
    // Touch devices have no hover; keep the dataframe actions reachable.
    "@media (pointer: coarse)": {
      ".dataframe-action-buttons": { opacity: 1 }
    },
    ".dataframe-action-buttons .MuiIconButton-root": {
      padding: getSpacingPx(SPACING.xs),
      color: theme.vars.palette.primary.main,
      borderRadius: BORDER_RADIUS.sm,
      "&:hover": {
        color: theme.vars.palette.primary.light,
        backgroundColor: `rgba(${theme.vars.palette.primary.mainChannel} / 0.1)`
      }
    },
    ".dataframe-action-buttons .MuiIconButton-root svg": {
      fontSize: "var(--fontSizeNormal)",
      "--nt-icon-size": "var(--fontSizeNormal)"
    }
  });

const DataframeRenderer: React.FC<DataframeRendererProps> = ({ dataframe }) => {
  const { t } = useTranslation();
  const theme = useTheme();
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

  const memoizedStyles = useMemo(() => styles(theme), [theme]);
  return (
    <div css={memoizedStyles} className="dataframe-renderer">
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
