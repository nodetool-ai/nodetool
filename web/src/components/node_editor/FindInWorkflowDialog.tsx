import { memo, useEffect, useRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useGlobalCombo } from "../../stores/KeyPressedStore";

import { Text, Caption, Box, ListGroup, ListItemRow, Tooltip, EmptyState, SearchInput } from "../ui_primitives";
import { SearchIcon, ArrowUpwardIcon, ArrowDownwardIcon } from "@nodetool-ai/ui/icons";
import { CloseButton } from "../ui_primitives";
import { useFindInWorkflow } from "../../hooks/useFindInWorkflow";
import "./FindInWorkflowDialog.css";

const RESULT_BUTTON_SX = {
  px: 4,
  py: 3,
  minHeight: "44px",
  borderBottom: 1,
  borderColor: "divider"
} as const;

interface FindInWorkflowDialogProps {
  workflowId: string;
}

const FindInWorkflowDialog: React.FC<FindInWorkflowDialogProps> = memo(
  ({ workflowId: _workflowId }: FindInWorkflowDialogProps) => {
    const { t } = useTranslation();
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLUListElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);

    const {
      isOpen,
      searchTerm,
      results,
      selectedIndex,
      closeFind,
      performSearch,
      goToSelected,
      navigateNext,
      navigatePrevious,
      clearSearch,
      activateResult,
      getNodeDisplayName
    } = useFindInWorkflow();

    useEffect(() => {
      if (isOpen) {
        const timeoutId = setTimeout(() => inputRef.current?.focus(), 50);
        return () => clearTimeout(timeoutId);
      }
    }, [isOpen]);

    // Click outside to close
    useEffect(() => {
      if (!isOpen) {
        return;
      }

      const handleClickOutside = (event: MouseEvent) => {
        if (
          containerRef.current &&
          !containerRef.current.contains(event.target as Node)
        ) {
          closeFind();
        }
      };

      let isMounted = true;

      // Delay adding the listener to avoid immediately closing on the same click that opened
      const timeoutId = setTimeout(() => {
        if (isMounted) {
          document.addEventListener("mousedown", handleClickOutside);
        }
      }, 100);

      return () => {
        isMounted = false;
        clearTimeout(timeoutId);
        document.removeEventListener("mousedown", handleClickOutside);
      };
    }, [isOpen, closeFind]);

    // The find field holds focus while these fire, so every binding is
    // allowInInputs — the same "always on while the dialog is open" gate the
    // window listener had.
    const inInputs = { active: isOpen, allowInInputs: true } as const;
    useGlobalCombo("escape", closeFind, inInputs);
    const activateSelectedAndClose = useCallback(() => {
      goToSelected();
      closeFind();
    }, [closeFind, goToSelected]);
    useGlobalCombo("enter", activateSelectedAndClose, inInputs);
    useGlobalCombo("enter+shift", navigatePrevious, inInputs);
    useGlobalCombo("arrowdown", navigateNext, inInputs);
    useGlobalCombo("arrowup", navigatePrevious, inInputs);
    // Swallow the browser's own Find while ours is open.
    useGlobalCombo("control+f", () => undefined, inInputs);
    useGlobalCombo("f+meta", () => undefined, inInputs);

    const handleResultClick = useCallback(
      (index: number) => {
        activateResult(index);
        closeFind();
      },
      [activateResult, closeFind]
    );

    if (!isOpen) {
      return null;
    }

    const formatNodeType = (type: string): string => {
      const parts = type.split(".");
      if (parts.length > 1) {
        return parts.slice(0, -1).join(".");
      }
      return type;
    };

    return (
      <Box
        ref={containerRef}
        className="find-dialog-container nt-web-find-in-workflow-dialog-b366f5-styles"
       
      >
        <Box className="find-header">
          <Box className="find-search">
            <SearchInput
              ref={inputRef}
              ariaLabel={t("i18n-next32.findInWorkflow.search")}
              placeholder={t("i18n-next32.findInWorkflow.search")}
              value={searchTerm}
              onChange={performSearch}
              onClear={clearSearch}
              escapeClears={false}
              fullWidth
            />
          </Box>
          <Box className="navigation-buttons">
            <Tooltip
              title={t("i18n-next32.findInWorkflow.previousMatch")}
              shortcut={["Shift", "Enter"]}
              describeChild
              disabled={results.length === 0}
            >
              <button
                type="button"
                className="nav-button"
                onClick={navigatePrevious}
                disabled={results.length === 0}
                aria-label={t("i18n-next32.findInWorkflow.previousMatch")}
              >
                <ArrowUpwardIcon fontSize="small" />
              </button>
            </Tooltip>
            <Tooltip
              title={t("i18n-next32.findInWorkflow.nextMatch")}
              shortcut={["Enter"]}
              describeChild
              disabled={results.length === 0}
            >
              <button
                type="button"
                className="nav-button"
                onClick={navigateNext}
                disabled={results.length === 0}
                aria-label={t("i18n-next32.findInWorkflow.nextMatch")}
              >
                <ArrowDownwardIcon fontSize="small" />
              </button>
            </Tooltip>
          </Box>
          <CloseButton
            onClick={closeFind}
            shortcut={["Esc"]}
            buttonSize="small"
            nodrag={false}
            className="nt-web-find-in-workflow-dialog-b366f5-sx-1"
          />
        </Box>

        <Box className="results-count">
          {results.length > 0 ? (
            <>
              {t("i18n-next32.findInWorkflow.resultsCount", { current: selectedIndex + 1, count: results.length })}
            </>
          ) : searchTerm ? (
            <>{t("i18n-next32.findInWorkflow.noNodesFound")}</>
          ) : (
            <>{t("i18n-next32.findInWorkflow.typeToSearch")}</>
          )}
        </Box>

        {results.length > 0 ? (
          <ListGroup className="results-list" ref={listRef}>
            {results.map((result, index) => (
              <ListItemRow
                key={result.node.id}
                className="result-item"
                disablePadding
                selected={index === selectedIndex}
                onClick={() => handleResultClick(index)}
                buttonSx={RESULT_BUTTON_SX}
              >
                <Box className="result-main">
                  <Box className="result-heading">
                    <Text className="result-name" size="small">
                      {getNodeDisplayName(result.node)}
                    </Text>
                    <Caption className="result-type">
                      {formatNodeType(result.node.type ?? "")}
                    </Caption>
                  </Box>
                  {result.matchedField ? (
                    <Caption className="result-snippet">
                      {result.matchedField}: {result.matchSnippet}
                    </Caption>
                  ) : null}
                </Box>
              </ListItemRow>
            ))}
          </ListGroup>
        ) : searchTerm ? (
          <EmptyState
            size="small"
            variant="no-results"
            icon={<SearchIcon />}
            title={t("i18n-next32.findInWorkflow.noMatchingNodes")}
          />
        ) : null}
      </Box>
    );
  }
);

FindInWorkflowDialog.displayName = "FindInWorkflowDialog";

export default FindInWorkflowDialog;
