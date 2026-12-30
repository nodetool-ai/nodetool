import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { PermMediaOutlinedIcon } from "@nodetool-ai/ui/icons";
import AssetGrid from "./AssetGrid";
import StorageAnalytics from "./StorageAnalytics";
import {
  Box,
  EmptyState,
  FlexColumn,
  LoadingSpinner,
  PageLayout,
  SPACING_PX
} from "../ui_primitives";
import useAssets from "../../serverState/useAssets";
import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import "./AssetExplorer.css";

// AssetGrid sizes itself for the narrow left panel (a top margin and a
// viewport-relative dropzone height cap). On the full-screen page those caps
// leave gaps, so override them to let the grid fill the manager content area.
/**
 * Full-screen Assets page. Reachable from the Library panel's full-page button; wraps the asset grid
 * in the shared manager chrome (header + back button) so it stays consistent
 * with the Collections, Models, and Workspaces pages.
 */
const AssetExplorer: React.FC = memo(() => {
  const { t } = useTranslation("translation", {
    keyPrefix: "i18n-next42-assets-grid"
  });
  const { folderFiles, isLoading, error, refetchAssets } =
    useAssets();

  return (
    <PageLayout
      icon={<PermMediaOutlinedIcon size="lg" />}
      title={t("explorer.title")}
      subtitle={t("explorer.subtitle")}
      docsTopic="assets"
      hideSubtitleOnMobile
      padded={false}
      actions={<StorageAnalytics assets={folderFiles} />}
    >
      <Box className="nt-web-asset-explorer-e25a56-grid-fill-styles">
        {isLoading ? (
          <FlexColumn justify="center" align="center" className="nt-web-asset-explorer-e25a56-sx-1">
            <LoadingSpinner size="large" text={t("states.loading")} />
          </FlexColumn>
        ) : error ? (
          <FlexColumn justify="center" align="center" className="nt-web-asset-explorer-e25a56-sx-1">
            <EmptyState
              variant="error"
              title={t("states.loadError.title")}
              description={error.message || t("states.loadError.description")}
              actionText={t("actions.retry")}
              onAction={refetchAssets}
            />
          </FlexColumn>
        ) : (
          <ContextMenuProvider>
            <AssetGrid
              maxItemSize={10}
              itemSpacing={SPACING_PX.micro}
              isHorizontal={true}
              isFullscreenAssets={true}
            />
          </ContextMenuProvider>
        )}
      </Box>
    </PageLayout>
  );
});

AssetExplorer.displayName = "AssetExplorer";

export default AssetExplorer;
