import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, ListGroup } from "../ui_primitives";
import RenderNamespaces from "./RenderNamespaces";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import { useShallow } from "zustand/react/shallow";
import { NamespaceTree } from "../../hooks/useNamespaceTree";
import { HomeNamespaceIcon } from "./NamespaceIcon";
import OptionalPacksSection from "./OptionalPacksSection";
import "./NamespacePanel.css";

interface NamespacePanelProps {
  namespaceTree: NamespaceTree;
}

const NamespacePanel: React.FC<NamespacePanelProps> = ({ namespaceTree }) => {
  const { t } = useTranslation();
  const { searchTerm, selectedPath, setSelectedPath } = useNodeMenuStore(
    useShallow((state) => ({
      searchTerm: state.searchTerm,
      selectedPath: state.selectedPath,
      setSelectedPath: state.setSelectedPath
    }))
  );
  const selectedProviderType = useNodeMenuStore(
    (state) => state.selectedProviderType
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

  const filteredTree = useMemo(() => {
    if (selectedProviderType === "all") {
      return namespaceTree;
    }

    const filterByProvider = (tree: NamespaceTree): NamespaceTree => {
      return Object.entries(tree).reduce<NamespaceTree>((acc, [key, node]) => {
        const children = filterByProvider(node.children);
        if (node.providerKind === selectedProviderType) {
          acc[key] = {
            ...node,
            children
          };
        }
        return acc;
      }, {});
    };

    return filterByProvider(namespaceTree);
  }, [namespaceTree, selectedProviderType]);

  const { localTree, providerTree } = useMemo(() => {
    const local: NamespaceTree = {};
    const providers: NamespaceTree = {};
    Object.entries(filteredTree).forEach(([key, value]) => {
      if (value.providerKind === "local") {
        local[key] = value;
      } else {
        providers[key] = value;
      }
    });

    return { localTree: local, providerTree: providers };
  }, [filteredTree]);

  const handleResetNamespacePath = useCallback(() => {
    setSelectedPath([]);
  }, [setSelectedPath]);

  return (
    <div className="namespace-panel-container">
      <ListGroup className="namespace-list">
        <div className="namespaces">
          <div
            className={`list-item ${selectedPathString ? "" : "selected"}`}
            onClick={handleResetNamespacePath}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleResetNamespacePath();
              }
            }}
            role="button"
            tabIndex={0}
          >
            <div className="namespace-item">
              <HomeNamespaceIcon />
              <span className="namespace-label">
                {searchTerm.length > minSearchTermLength
                  ? t("i18n-next74.nodeMenu.namespacePanel.allResults")
                  : t("i18n-next74.nodeMenu.namespacePanel.home")}
              </span>
            </div>
          </div>
        </div>
        {Object.keys(localTree).length > 0 && (
          <>
            <Text className="namespace-section-title">
              {t("i18n-next74.nodeMenu.namespacePanel.local")}
            </Text>
            <div className="namespace-list-local">
              <RenderNamespaces tree={localTree} />
            </div>
          </>
        )}
        {Object.keys(providerTree).length > 0 && (
          <>
            <Text className="namespace-section-title providers">
              {t("i18n-next74.nodeMenu.namespacePanel.providers")}
            </Text>
            <div className="namespace-list-providers">
              <RenderNamespaces tree={providerTree} />
            </div>
          </>
        )}
        <OptionalPacksSection />
      </ListGroup>
    </div>
  );
};

export default memo(NamespacePanel);
