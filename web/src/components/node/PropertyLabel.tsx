/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import React, { memo, useContext, useMemo } from "react";
import { titleizeString } from "../../utils/titleizeString";
import isEqual from "../../utils/isEqual";
import { Tooltip } from "../ui_primitives";
import { TypeMetadata } from "../../stores/ApiTypes";
import HandleTooltip from "../HandleTooltip";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { useEditorScope } from "../editor_ui";
import {
  useInspectorHeaderActions,
  useInspectorHeaderReset,
  useInspectorHeaderSupplemental
} from "../../contexts/InspectorPropertyHeaderContext";
import { FlexRow } from "../ui_primitives";
import { PropertyHandleTooltipContext } from "../../contexts/PropertyHandleTooltipContext";
import { TOOLTIP_DESCRIPTION_DELAY } from "../../config/constants";
import "./PropertyLabel.css";

interface PropertyLabelProps {
  id: string;
  name: string;
  description?: string | null;
  isDynamicProperty?: boolean;
  /**
   * Whether to display the tooltip. Defaults to true. When set to false the
   * tooltip content is omitted so nothing is rendered when the user hovers
   * the label.
   */
  showTooltip?: boolean;
  /**
   * Controls the density/spacing of the label. When "compact", removes the bottom margin.
   * Defaults to "normal".
   */
  density?: "compact" | "normal";
  /**
   * When true, shows the description as inline text below the label instead
   * of only in a tooltip. Useful in the Inspector where there is more space.
   */
  showDescriptionInline?: boolean;
  handleTooltipType?: TypeMetadata;
  handleTooltipPosition?: "left" | "right";
}

const rootStyles = (theme: Theme, density: "compact" | "normal") =>
  css({
    width: "100%",
    height: "auto",
    padding: 0,
    overflow: "visible",
    flexGrow: 1,
    marginBottom: density === "compact" ? 0 : theme.spacing(1),
    "&:hover": {
      "& label": {
        opacity: 0.94
      }
    },
    "& label": {
      display: "block",
      fontWeight: 500,
      fontSize: theme.fontSizeSmall,
      color: theme.vars.palette.text.secondary,
      padding: 0,
      margin: 0,
      lineHeight: "1em",
      maxHeight: "2em",
      minHeight: "13px",
      textTransform: "capitalize",
      letterSpacing: "0.01em",
      userSelect: "none"
    },
    ".inspector-header-toolbar .inspector-reset-button": {
      padding: 0,
      margin: 0,
      width: 26,
      height: 26,
      flexShrink: 0,
      "& svg": {
        fontSize: "1.0625rem !important",
        "--nt-icon-size": "1.0625rem"
      }
    },
    ".inspector-header-toolbar .inspector-reset-button.is-changed": {
      color: theme.vars.palette.common.white,
      opacity: 1
    },
    ".inspector-header-toolbar .inspector-reset-button.is-changed:hover": {
      color: theme.vars.palette.common.white,
      opacity: 0.85
    },
    ".inspector-header-toolbar .inspector-reset-button.Mui-disabled": {
      opacity: 0.5,
      color: theme.vars.palette.text.disabled
    },
    ".inspector-header-toolbar .MuiIconButton-root": {
      padding: 0,
      margin: 0,
      width: 20,
      height: 20
    },
    ".inspector-header-toolbar .MuiIconButton-root svg": {
      fontSize: "var(--fontSizeSmall)",
      "--nt-icon-size": "var(--fontSizeSmall)"
    },
    ".inspector-header-toolbar .inspector-supplemental-action": {
      width: 22,
      height: 22,
      padding: 0,
      margin: 0,
      flexShrink: 0,
      color: theme.vars.palette.common.white,
      "& svg": {
        fontSize: "0.9375rem !important",
        "--nt-icon-size": "0.9375rem"
      },
      "&:hover": {
        color: theme.vars.palette.common.white,
        opacity: 0.85,
        backgroundColor: theme.vars.palette.c_overlay
      }
    },
    ".inspector-header-toolbar .copy-button:not(.inspector-supplemental-action) svg":
      {
        fontSize: "0.75rem !important",
        "--nt-icon-size": "0.75rem"
      },
    ".inspector-header-toolbar .property-visibility-toggle": {
      width: 22,
      height: 22,
      padding: 0,
      margin: 0,
      flexShrink: 0
    },
    ".inspector-header-toolbar .property-visibility-toggle svg": {
      fontSize: "0.9375rem !important",
      "--nt-icon-size": "0.9375rem"
    }
  });

const PropertyLabel: React.FC<PropertyLabelProps> = ({
  id,
  name,
  description,
  showTooltip = true,
  isDynamicProperty = false,
  density = "normal",
  showDescriptionInline = false,
  handleTooltipType,
  handleTooltipPosition = "left"
}) => {
  const theme = useTheme();
  const contextHandleTooltipType = useContext(PropertyHandleTooltipContext);
  const resolvedHandleTooltipType = handleTooltipType ?? contextHandleTooltipType;
  const scope = useEditorScope();
  const formattedName = useMemo(() => {
    if (isDynamicProperty) {
      return name;
    }
    return titleizeString(name);
  }, [name, isDynamicProperty]);

  const isInspector = scope === "inspector";
  const headerActions = useInspectorHeaderActions();
  const headerReset = useInspectorHeaderReset();
  const headerSupplemental = useInspectorHeaderSupplemental();
  const hasHeaderActions =
    isInspector &&
    (headerActions != null ||
      headerReset != null ||
      headerSupplemental != null);
  // Only show inline descriptions when explicitly requested, not automatically in inspector
  const shouldShowInlineDescription = showDescriptionInline && !isInspector;
  const rootCss = useMemo(() => rootStyles(theme, density), [theme, density]);
  const label = (
    <label draggable={false} htmlFor={id}>
      {formattedName}
    </label>
  );

  const labelWithTooltip = resolvedHandleTooltipType ? (
    <HandleTooltip
      typeMetadata={resolvedHandleTooltipType}
      paramName={name}
      handlePosition={handleTooltipPosition}
      variant="property"
    >
      {label}
    </HandleTooltip>
  ) : (
    <Tooltip
      title={showTooltip ? description || "" : ""}
      delay={TOOLTIP_DESCRIPTION_DELAY}
      placement="left"
      slotProps={{
        popper: {
          modifiers: [
            {
              name: "offset",
              options: {
                offset: density === "compact" ? [0, 64] : [0, 16]
              }
            }
          ]
        }
      }}
      disableInteractive
    >
      {label}
    </Tooltip>
  );

  const labelBlock = (
    <>
      {hasHeaderActions ? (
        <FlexRow
          className="property-label-row nt-web-property-label-4942c2-sx-1"
          align="center"
          gap={0.5}
         
        >
          <div className="property-label-main nt-web-property-label-4942c2-label-main-styles">
            {labelWithTooltip}
          </div>
          <FlexRow
            className="property-label-actions inspector-header-toolbar inspector-toolbar-hoverable nt-web-property-label-4942c2-sx-2"
            align="center"
            gap={0.5}
           
          >
            {headerSupplemental}
            {headerReset}
            {headerActions}
          </FlexRow>
        </FlexRow>
      ) : (
        labelWithTooltip
      )}
      {shouldShowInlineDescription && description && (
        <span className="nt-web-property-label-4942c2-inline-description-styles">{description}</span>
      )}
    </>
  );

  return (
    <div
      className={`property-label${hasHeaderActions ? " property-label-with-actions" : ""}`}
      css={rootCss}
    >
      {labelBlock}
    </div>
  );
};

export default memo(PropertyLabel, isEqual);
