import { memo, useCallback, useState, useMemo, type Ref } from "react";
import { useTranslation } from "react-i18next";
import {
  Text,
  Box,
  Collapse,
  BORDER_RADIUS,
  SPACING,
  getSpacingPx,
  Tooltip
} from "../ui_primitives";
import { ExpandMoreIcon } from "@nodetool-ai/ui/icons";
import { NodeMetadata } from "../../stores/ApiTypes";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import { formatNodeDocumentation } from "../../stores/formatNodeDocumentation";
import { colorForType } from "../../config/data_types";
import { IconForType } from "../../config/IconForType";
import { HighlightText } from "../ui_primitives";
import { getProviderKindForNamespace } from "../../utils/nodeProvider";
import { useFavoriteNodesStore } from "../../stores/FavoriteNodesStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { FavoriteButton } from "../ui_primitives";
import { NOTIFICATION_TIMEOUT_SHORT } from "../../config/constants";
import { getBasicNode } from "../../config/basicNodes";
import "./SearchResultItem.css";

const COMPACT_SVG_PROPS = { width: "14px", height: "14px" } as const;
const EXPANDED_SVG_PROPS = { width: "16px", height: "16px" } as const;

const COMPACT_BG_STYLE: React.CSSProperties = {
  backgroundColor: "var(--nt-color-bg)",
  width: "18px",
  height: "18px",
  margin: 0,
  padding: getSpacingPx(SPACING.micro),
  borderRadius: BORDER_RADIUS.sm
};

const EXPANDED_CONTAINER_STYLE: React.CSSProperties = {
  marginLeft: "0",
  marginTop: "0"
};

const EXPANDED_BG_STYLE: React.CSSProperties = {
  backgroundColor: "var(--nt-color-action-hover)",
  border: "1px solid var(--nt-color-divider)",
  margin: "0",
  padding: getSpacingPx(SPACING.xs),
  borderRadius: BORDER_RADIUS.md,
  width: "28px",
  height: "28px"
};

interface SearchResultItemProps {
  node: NodeMetadata;
  onDragStart: (
    node: NodeMetadata,
    event: React.DragEvent<HTMLDivElement>
  ) => void;
  onDragEnd?: () => void;
  onClick: (node: NodeMetadata) => void;
  isKeyboardSelected?: boolean;
  /**
   * Compact mode: single-line title-only row, no description / tags /
   * expandable I/O details. Used by the left-panel sidebar where horizontal
   * space is narrow (~280 px). Default false.
   */
  compact?: boolean;
  ref?: Ref<HTMLDivElement>;
}

const SearchResultItem = memo(function SearchResultItem({
  node,
  onDragStart,
  onDragEnd,
  onClick,
  isKeyboardSelected = false,
  compact = false,
  ref
}: SearchResultItemProps) {
  const { t } = useTranslation();
  const outputType = node.outputs.length > 0 ? node.outputs[0].type.type : "";
  const providerKind = getProviderKindForNamespace(node.namespace);
  const basic = node.searchInfo?.pinnedAsBasic
    ? getBasicNode(node.node_type)
    : undefined;
  const basicLabel = basic
    ? t(`i18n-next50-node-menu.quickActions.action.${basic.key}`, {
        defaultValue: basic.label
      })
    : undefined;
  const title = basicLabel ?? node.title;
  // "Text" adds a node titled "String", so the tag names the node it adds.
  const basicTag =
    basicLabel && basicLabel !== node.title
      ? t("i18n-next50-node-menu.search.basicNode", { title: node.title })
      : t("i18n-next50-node-menu.search.basic");
  const searchTerm = useNodeMenuStore((state) => state.searchTerm);
  const isFavorite = useFavoriteNodesStore((state) =>
    state.isFavorite(node.node_type)
  );
  const toggleFavorite = useFavoriteNodesStore((state) => state.toggleFavorite);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const handleFavoriteToggle = useCallback(
    (next: boolean) => {
      toggleFavorite(node.node_type);
      addNotification({
        type: "info",
        content: next
          ? t("i18n-next50-node-menu.favorites.addedNotification")
          : t("i18n-next50-node-menu.favorites.removedNotification"),
        timeout: NOTIFICATION_TIMEOUT_SHORT
      });
    },
    [toggleFavorite, addNotification, node.node_type]
  );

  const { description, tags } = useMemo(
    () =>
      formatNodeDocumentation(node.description, searchTerm, node.searchInfo),
    [node.description, searchTerm, node.searchInfo]
  );

  const matchingTags = useMemo(() => {
    if (!searchTerm) {
      return [];
    }
    const searchLower = searchTerm.toLowerCase();
    return tags.filter((tag) => tag.toLowerCase().includes(searchLower));
  }, [searchTerm, tags]);

  const [isExpanded, setIsExpanded] = useState(false);

  const handleClick = useCallback(() => {
    onClick(node);
  }, [onClick, node]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onClick(node);
      }
    },
    [onClick, node]
  );

  const handleToggleExpand = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setIsExpanded((prev) => !prev);
  }, []);

  const handleExpandKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      setIsExpanded((prev) => !prev);
    }
  }, []);

  const handleDragStart = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      onDragStart(node, event);
    },
    [onDragStart, node]
  );

  if (compact) {
    return (
      <div
        ref={ref}
        className={`search-result-item ${isKeyboardSelected ? "keyboard-selected" : ""}`}
        data-compact="true"
        role="button"
        tabIndex={0}
        draggable
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onDragStart={handleDragStart}
        onDragEnd={onDragEnd}
      >
        <IconForType
          iconName={outputType}
          bgStyle={COMPACT_BG_STYLE}
          svgProps={COMPACT_SVG_PROPS}
        />
        <Text className="result-title" component="div">
          <HighlightText
            text={title}
            query={searchTerm}
            matchStyle="primary"
          />
        </Text>
        {basic && (
          <span className="result-tag basic-tag">
            {basicTag}
          </span>
        )}
        <span className="provider-tag" data-provider-kind={providerKind}>
          {providerKind === "api" ? "API" : t("i18n-next50-node-menu.search.local")}
        </span>
        <FavoriteButton
          isFavorite={isFavorite}
          onToggle={handleFavoriteToggle}
          buttonSize="small"
        />
      </div>
    );
  }

  return (
    <div
      ref={ref}
      className={`search-result-item ${isExpanded ? "expanded" : ""} ${isKeyboardSelected ? "keyboard-selected" : ""}`}
      role="button"
      tabIndex={0}
      draggable
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onDragStart={handleDragStart}
      onDragEnd={onDragEnd}
    >
      <div className="result-header">
        <div className="result-main">
          <div className="result-title-row">
            <IconForType
              iconName={outputType}
              containerStyle={EXPANDED_CONTAINER_STYLE}
              bgStyle={EXPANDED_BG_STYLE}
              svgProps={EXPANDED_SVG_PROPS}
            />
            <Text className="result-title" component="div">
              <HighlightText
                text={title}
                query={searchTerm}
                matchStyle="primary"
              />
            </Text>
            {basic && (
              <span className="result-tag basic-tag">
                {basicTag}
              </span>
            )}
            {matchingTags.length > 0 && (
              <div className="matched-tags-inline">
                {matchingTags.slice(0, 2).map((tag, idx) => (
                  <span
                    key={`${node.node_type}-tag-${tag}-${idx}`}
                    className="result-tag matched"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}
            <span className="provider-tag" data-provider-kind={providerKind}>
              {providerKind === "api" ? "API" : t("i18n-next50-node-menu.search.local")}
            </span>
          </div>
        </div>
        <div className="result-header-right">
          <Text className="result-namespace" component="div">
            <HighlightText
              text={node.namespace}
              query={searchTerm}
              matchStyle="primary"
            />
          </Text>
          <FavoriteButton
            isFavorite={isFavorite}
            onToggle={handleFavoriteToggle}
            buttonSize="small"
          />
          <Tooltip title={isExpanded ? t("i18n-next50-node-menu.search.collapseDetails") : t("i18n-next50-node-menu.search.showDetails")}>
            <div
              className={`expand-indicator ${isExpanded ? "expanded" : ""}`}
              role="button"
              tabIndex={0}
              onClick={handleToggleExpand}
              onKeyDown={handleExpandKeyDown}
              aria-expanded={isExpanded}
              aria-label={isExpanded ? t("i18n-next50-node-menu.search.collapseDetails") : t("i18n-next50-node-menu.search.showDetails")}
            >
              <ExpandMoreIcon />
            </div>
          </Tooltip>
        </div>
      </div>

      {description && (
        <Text className="result-description" component="div">
          <HighlightText
            text={description}
            query={searchTerm}
            matchStyle="primary"
          />
        </Text>
      )}

      {/* Input/Output info - click to expand (absolutely positioned overlay) */}
      <Collapse in={isExpanded} timeout={150} className="io-info-wrapper">
        <Box className="io-info">
          {node.properties.length > 0 && (
            <Box className="io-row">
              <span className="io-label">{t("i18n-next50-node-menu.search.input")}:</span>
              <Box className="io-items">
                {node.properties.slice(0, 6).map((prop) => (
                  <span
                    key={prop.name}
                    className="io-item"
                    style={{
                      borderColor: colorForType(prop.type.type)
                    }}
                  >
                    {prop.name}
                  </span>
                ))}
                {node.properties.length > 6 && (
                  <span
                    className="io-item"
                    style={{ borderColor: "var(--palette-grey-500)" }}
                  >
                    +{node.properties.length - 6}
                  </span>
                )}
              </Box>
            </Box>
          )}
          {node.outputs.length > 0 && (
            <Box className="io-row">
              <span className="io-label">{t("i18n-next50-node-menu.search.output")}:</span>
              <Box className="io-items">
                {node.outputs.map((output) => (
                  <span
                    key={output.name}
                    className="io-item"
                    style={{
                      borderColor: colorForType(output.type.type)
                    }}
                  >
                    {output.type.type}
                  </span>
                ))}
              </Box>
            </Box>
          )}
        </Box>
      </Collapse>
    </div>
  );
});

export default SearchResultItem;
