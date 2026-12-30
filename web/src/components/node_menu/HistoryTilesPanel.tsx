import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { EmptyState, FlexColumn } from "../ui_primitives";
import SearchResultsPanel from "./SearchResultsPanel";
import useMetadataStore from "../../stores/MetadataStore";
import { useRecentNodesStore } from "../../stores/RecentNodesStore";
import "./HistoryTilesPanel.css";

/**
 * Left-panel History view: virtualized list of recently-used nodes,
 * resolved against MetadataStore. Same compact row style as Search.
 */
const HistoryTilesPanel = memo(() => {
  const { t } = useTranslation();
  const recent = useRecentNodesStore((s) => s.recentNodes);
  const metadataRecord = useMetadataStore((s) => s.metadata);

  const nodes = useMemo(
    () =>
      recent
        .map((r) => metadataRecord[r.nodeType])
        .filter((m): m is NonNullable<typeof m> => Boolean(m)),
    [recent, metadataRecord]
  );

  return (
    <div className="history-tiles nt-web-history-tiles-panel-32b64a-styles">
      <div className="history-list">
        {nodes.length === 0 ? (
          <FlexColumn gap={2} justify="center" align="center" className="nt-web-history-tiles-panel-32b64a-sx-1">
            <EmptyState
              title={t("i18n-next50-node-menu.history.emptyTitle")}
              description={t("i18n-next50-node-menu.history.emptyDescription")}
            />
          </FlexColumn>
        ) : (
          <SearchResultsPanel searchNodes={nodes} compact />
        )}
      </div>
    </div>
  );
});

HistoryTilesPanel.displayName = "HistoryTilesPanel";

export default HistoryTilesPanel;
