import { useTheme } from "@mui/material/styles";
import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Caption, Text, BORDER_RADIUS, SPACING, getSpacingPx } from "../ui_primitives";
import { FavoriteButton } from "../ui_primitives";
import { IconForType } from "../../config/IconForType";
import { colorForType } from "../../config/data_types";
import { useFavoriteNodesStore } from "../../stores/FavoriteNodesStore";
import type { NodeMetadata } from "../../stores/ApiTypes";
import { nodeTypeDisplayName } from "../../constants/nodeTypes";
import "./NodeLibraryRow.css";

const NODE_ROW_SVG_PROPS = { width: 12, height: 12, style: { opacity: 0.4 } } as const;

interface NodeLibraryRowProps {
  node: NodeMetadata;
  onDragStart: (
    node: NodeMetadata,
    event: React.DragEvent<HTMLDivElement>
  ) => void;
  onDragEnd?: () => void;
  onClick: (node: NodeMetadata) => void;
  onHover?: (node: NodeMetadata) => void;
}

/**
 * A single node row in the Node Library: a type-tinted icon tile, the node
 * title with its namespace below it (so same-named nodes from different
 * providers can be told apart), and a favorite star that stays hidden until
 * hover (always shown when the node is already favorited).
 */
const NodeLibraryRow = memo<NodeLibraryRowProps>(
  ({ node, onDragStart, onDragEnd, onClick, onHover }) => {
    const { t } = useTranslation();
    const theme = useTheme();
    const outputType =
      node.outputs.length > 0 ? node.outputs[0].type.type : "";
    const typeColor = outputType ? colorForType(outputType) : null;

    const isFavorite = useFavoriteNodesStore((s) =>
      s.isFavorite(node.node_type)
    );
    const toggleFavorite = useFavoriteNodesStore((s) => s.toggleFavorite);

    const handleFavoriteToggle = useCallback(() => {
      toggleFavorite(node.node_type);
    }, [toggleFavorite, node.node_type]);

    const handleClick = useCallback(() => onClick(node), [onClick, node]);
    const handleHover = useCallback(() => onHover?.(node), [onHover, node]);
    const handleDragStart = useCallback(
      (event: React.DragEvent<HTMLDivElement>) => onDragStart(node, event),
      [onDragStart, node]
    );

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick(node);
        }
      },
      [onClick, node]
    );

    const tileColor = typeColor ?? theme.vars.palette.text.secondary;
    const tileBg = typeColor
      ? `color-mix(in srgb, ${typeColor} 8%, transparent)`
      : theme.vars.palette.action.hover;
    const tileBorder = typeColor
      ? `1px solid color-mix(in srgb, ${typeColor} 14%, transparent)`
      : `1px solid ${theme.vars.palette.divider}`;

    const replacementTitle = node.replaced_by
      ? nodeTypeDisplayName(node.replaced_by)
      : null;

    const containerStyle = useMemo(
      () => ({
        color: tileColor,
        flexShrink: 0 as const,
        width: "22px",
        height: "22px",
        margin: `0 ${getSpacingPx(SPACING.micro)}`
      }),
      [tileColor]
    );

    const bgStyleMemo = useMemo(
      () => ({
        background: tileBg,
        border: tileBorder,
        borderRadius: BORDER_RADIUS.md
      }),
      [tileBg, tileBorder]
    );

    return (
      <div
       
        className={`nl-row ${isFavorite ? "is-favorite" : ""} nt-web-node-library-row-a3626a-row-styles`}
        role="button"
        tabIndex={0}
        draggable
        onClick={handleClick}
        onMouseEnter={handleHover}
        onFocus={handleHover}
        onDragStart={handleDragStart}
        onDragEnd={onDragEnd}
        onKeyDown={handleKeyDown}
        title={
          node.deprecated
            ? replacementTitle
              ? t("i18n-next50-node-menu.library.deprecatedTitleWithReplacement", {
                  title: node.title,
                  replacement: replacementTitle
                })
              : t("i18n-next50-node-menu.library.deprecatedTitle", {
                  title: node.title
                })
            : node.title
        }
      >
        <IconForType
          iconName={outputType}
          showTooltip={false}
          containerStyle={containerStyle}
          bgStyle={bgStyleMemo}
          svgProps={NODE_ROW_SVG_PROPS}
        />
        <div className="nl-row-text">
          <Text className="nl-row-title" component="div">
            {node.title}
            {node.deprecated && (
              <Caption component="span" className="nt-web-node-library-row-a3626a-sx-1">
                {t("i18n-next50-node-menu.library.deprecated")}
              </Caption>
            )}
          </Text>
          {node.namespace && (
            <Caption className="nl-row-namespace" component="div">
              {node.namespace}
            </Caption>
          )}
        </div>
        <span className="nl-fav">
          <FavoriteButton
            isFavorite={isFavorite}
            onToggle={handleFavoriteToggle}
            buttonSize="small"
          />
        </span>
      </div>
    );
  }
);

NodeLibraryRow.displayName = "NodeLibraryRow";

export default NodeLibraryRow;
