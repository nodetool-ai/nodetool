import React, { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Text,
  EditorButton,
  Box,
  ListGroup,
  SPACING,
  getSpacingPx
} from "../ui_primitives";
import { NodeMetadata } from "../../stores/ApiTypes";
import NamespacePanel from "./NamespacePanel";
import RenderNodes from "./RenderNodes";
import MissingKeyNodesNotice from "./MissingKeyNodesNotice";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import { useShallow } from "zustand/react/shallow";
import NodeInfo from "./NodeInfo";
import QuickActionTiles from "./QuickActionTiles";
import RecentNodesTiles from "./RecentNodesTiles";
import FavoritesTiles from "./FavoritesTiles";
import isEqual from "../../utils/isEqual";
import { AddCircleOutlineIcon as AddCircleOutline } from "@nodetool-ai/ui/icons";
import { NamespaceTree } from "../../hooks/useNamespaceTree";
import { useOpenPackageManager } from "../../hooks/useOpenPackageManager";
import { isCloudProfile } from "../../lib/runtimeConfig";
import "./NamespaceList.css";

interface NamespaceListProps {
  namespaceTree: NamespaceTree;
}

const NoSelectionContent = memo(function NoSelectionContent({
  searchTerm,
  selectedPathString,
  minSearchTermLength
}: {
  searchTerm: string;
  selectedPathString: string;
  minSearchTermLength: number;
}) {
  const { t } = useTranslation();
  const openPacksPanel = useOpenPackageManager();

  return (
    <div className="no-selection">
      {searchTerm.length > minSearchTermLength ? (
        <>
          <p>
            {selectedPathString ? (
              <>
                {t("namespaceList.nothingInNamespace", { searchTerm })}
              </>
            ) : (
              <>
                {t("namespaceList.nothingFound", { searchTerm })}
              </>
            )}
          </p>
          <ul className="no-results">
            {selectedPathString && (
              <li>
                {t("namespaceList.clickHighlighted")}
              </li>
            )}
            <li>{t("namespaceList.typeToSearch")}</li>
            <li>{t("namespaceList.clearSearchHint")}</li>
          </ul>
        </>
      ) : null}
      {!isCloudProfile() && (
        <div className="node-packs-info">
          <EditorButton
            startIcon={<AddCircleOutline />}
            size="small"
            variant="outlined"
            onClick={openPacksPanel}
            style={{
              marginTop: getSpacingPx(SPACING.md),
              marginBottom: getSpacingPx(SPACING.md),
              textTransform: "none",
              lineHeight: "1.5",
              padding: getSpacingPx(SPACING.xl)
            }}
          >
            {t("namespaceList.installPacks")}
          </EditorButton>
        </div>
      )}
    </div>
  );
});

const InfoBox = memo(function InfoBox({
  searchTerm,
  minSearchTermLength,
  selectedPathString,
  searchResults,
  allSearchMatches
}: {
  searchTerm: string;
  minSearchTermLength: number;
  selectedPathString: string;
  searchResults: NodeMetadata[];
  allSearchMatches: NodeMetadata[];
}) {
  const { t } = useTranslation();
  const buildContextMessage = () => {
    if (searchTerm.length > minSearchTermLength) {
      const matchCount = searchResults.length;
      const totalMatches = allSearchMatches.length;
      if (selectedPathString) {
        return t("i18n-next74.nodeMenu.namespacePanel.resultsInPath", {
          count: matchCount,
          path: selectedPathString,
          term: searchTerm,
          total: totalMatches
        });
      }
      return t("i18n-next74.nodeMenu.namespacePanel.resultsRelevant", {
        count: matchCount,
        term: searchTerm
      });
    }
    if (selectedPathString) {
      return t("i18n-next74.nodeMenu.namespacePanel.nodesInPath", {
        count: searchResults.length,
        path: selectedPathString
      });
    }
    return t("i18n-next74.nodeMenu.namespacePanel.nodesMatchFilters", {
      count: searchResults.length
    });
  };

  return (
    <Box className="info-box">
      <Text size="small" className="result-info">
        {buildContextMessage()}
      </Text>
      <MissingKeyNodesNotice className="missing-key-notice" />
    </Box>
  );
});

const NamespaceList: React.FC<NamespaceListProps> = ({
  namespaceTree
}) => {
  const {
    searchTerm,
    selectedPath,
    searchResults,
    allSearchMatches,
    hoveredNode,
    selectedInputType,
    selectedOutputType,
    selectedProviderType
  } = useNodeMenuStore(
    useShallow((state) => ({
      searchTerm: state.searchTerm,
      selectedPath: state.selectedPath,
      searchResults: state.searchResults,
      allSearchMatches: state.allSearchMatches,
      hoveredNode: state.hoveredNode,
      selectedInputType: state.selectedInputType,
      selectedOutputType: state.selectedOutputType,
      selectedProviderType: state.selectedProviderType
    }))
  );

  const selectedPathString = useMemo(
    () => selectedPath.join("."),
    [selectedPath]
  );

  const minSearchTermLength =
    searchTerm.includes("+") ||
    searchTerm.includes("-") ||
    searchTerm.includes("*") ||
    searchTerm.includes("/")
      ? 0
      : 1;

  const isHomeLayout = !(
    selectedPathString ||
    searchTerm ||
    selectedInputType ||
    selectedOutputType ||
    selectedProviderType !== "all"
  );

  return (
    <div
      className={`nt-namespace-list-root ${
        (searchTerm.length > minSearchTermLength ||
          selectedInputType ||
          selectedOutputType ||
          selectedProviderType !== "all") &&
        searchResults.length > 0
          ? "has-search-results"
          : "no-search-results"
      } ${isHomeLayout ? "home-layout" : ""}`}
    >
      <Box className="list-box">
        <NamespacePanel namespaceTree={namespaceTree} />
        {selectedPathString ||
        searchTerm ||
        selectedInputType ||
        selectedOutputType ||
        selectedProviderType !== "all" ? (
          <>
            <ListGroup className={`node-list ${searchTerm ? "expanded" : ""}`}>
              <RenderNodes nodes={searchResults} />
            </ListGroup>
            {!searchTerm && (
              <div className="node-info-container">
                {hoveredNode && <NodeInfo nodeMetadata={hoveredNode} />}
              </div>
            )}
          </>
        ) : (
          <>
            <NoSelectionContent
              searchTerm={searchTerm}
              selectedPathString={selectedPathString}
              minSearchTermLength={minSearchTermLength}
            />
            <div className="quick-action-tiles-container">
              <QuickActionTiles group="basics" />
              <FavoritesTiles />
              <RecentNodesTiles />
              <QuickActionTiles group="more" />
            </div>
          </>
        )}
      </Box>
      {/* The toolbar already shows the total node count on the home view. */}
      {isHomeLayout ? (
        <Box className="info-box">
          <MissingKeyNodesNotice className="missing-key-notice" />
        </Box>
      ) : (
        <InfoBox
          searchTerm={searchTerm}
          minSearchTermLength={minSearchTermLength}
          selectedPathString={selectedPathString}
          searchResults={searchResults}
          allSearchMatches={allSearchMatches}
        />
      )}
    </div>
  );
};

export default memo(NamespaceList, isEqual);
