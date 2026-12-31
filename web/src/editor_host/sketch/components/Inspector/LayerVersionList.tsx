/** Collapsible version history list for a single generated layer. */

import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExpandMoreIcon, ExpandLessIcon } from "@nodetool-ai/ui/icons";

import { FlexColumn, FlexRow, Text, LoadingSpinner, EmptyState, ToolbarIconButton } from "../../../../components/ui_primitives";
import { useSketchSessionStore } from "../../stores/SketchSessionStore";
import {
  useLayerVersions,
  useSetLayerVersionFavorite,
  useDeleteLayerVersion
} from "../../hooks/useLayerVersions";
import { LayerVersionRow } from "./LayerVersionRow";
import "./LayerVersionList.css";

interface LayerVersionListProps {
  documentId: string;
  layerId: string;
}

export const LayerVersionList: React.FC<LayerVersionListProps> = memo(
  ({ documentId, layerId }) => {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(false);

    const { data: versions, isLoading, error } = useLayerVersions(
      expanded ? documentId : null,
      expanded ? layerId : null
    );

    const setFavoriteMutation = useSetLayerVersionFavorite();
    const deleteMutation = useDeleteLayerVersion();
    const restoreVersion = useSketchSessionStore((s) => s.restoreVersion);

    const toggleExpanded = useCallback(() => {
      setExpanded((v) => !v);
    }, []);

    const handleRestore = useCallback(
      (versionId: string) => {
        restoreVersion(layerId, versionId);
      },
      [restoreVersion, layerId]
    );

    const handleSetFavorite = useCallback(
      (versionId: string, favorite: boolean) => {
        setFavoriteMutation.mutate({
          id: documentId,
          layerId,
          versionId,
          favorite
        });
      },
      [setFavoriteMutation, documentId, layerId]
    );

    const handleDelete = useCallback(
      (versionId: string) => {
        deleteMutation.mutate({ id: documentId, layerId, versionId });
      },
      [deleteMutation, documentId, layerId]
    );

    const sorted = useMemo(
      () => (versions ? [...versions].reverse() : []),
      [versions]
    );
    const count = sorted.length;

    return (
      <FlexColumn gap={0} className="nt-web-layer-version-list-005198-section-styles">
        <FlexRow
          align="center"
          justify="space-between"
          fullWidth
          className="nt-web-layer-version-list-005198-header-styles"
          onClick={toggleExpanded}
          role="button"
          tabIndex={0}
          aria-expanded={expanded}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggleExpanded();
            }
          }}
        >
          <Text size="small" weight={500}>
            {expanded && count > 0 ? t("i18n-next52.sketch.versions.title", { count }) : t("i18n-next52.sketch.versions.title")}
          </Text>
          <ToolbarIconButton
            icon={expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            tooltip={expanded ? t("i18n-next52.sketch.versions.collapse") : t("i18n-next52.sketch.versions.expand")}
            size="small"
            onClick={(e) => {
              e.stopPropagation();
              toggleExpanded();
            }}
            aria-label={expanded ? t("i18n-next52.sketch.versions.collapse") : t("i18n-next52.sketch.versions.expand")}
          />
        </FlexRow>

        {expanded && (
          <FlexColumn gap={0} className="nt-web-layer-version-list-005198-sx-1">
            {isLoading && (
              <FlexRow justify="center" className="nt-web-layer-version-list-005198-sx-2">
                <LoadingSpinner size="small" />
              </FlexRow>
            )}

            {error && (
              <EmptyState
                variant="error"
                size="small"
                title={t("i18n-next52.sketch.versions.loadFailed")}
              />
            )}

            {!isLoading && !error && sorted.length === 0 && (
              <EmptyState
                variant="empty"
                size="small"
                title={t("i18n-next52.sketch.versions.empty")}
                description={t("i18n-next52.sketch.versions.emptyDescription")}
              />
            )}

            {!isLoading &&
              !error &&
              sorted.map((version) => (
                <LayerVersionRow
                  key={version.id}
                  version={version}
                  onRestore={handleRestore}
                  onSetFavorite={handleSetFavorite}
                  onDelete={handleDelete}
                  isFavoriting={
                    setFavoriteMutation.isPending &&
                    setFavoriteMutation.variables?.versionId === version.id
                  }
                  isDeleting={
                    deleteMutation.isPending &&
                    deleteMutation.variables?.versionId === version.id
                  }
                />
              ))}
          </FlexColumn>
        )}
      </FlexColumn>
    );
  }
);

LayerVersionList.displayName = "LayerVersionList";

export default LayerVersionList;
