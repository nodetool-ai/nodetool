/**
 * Side panel for browsing and managing workflow version history.
 */

import React, { useCallback, useMemo, useState, memo } from "react";
import { useTranslation } from "react-i18next";
import { CompareIcon } from "@nodetool-ai/ui/icons";
import VersionListItem from "./VersionListItem";
import { VersionDiff } from "./VersionDiff";
import { GraphVisualDiff } from "./GraphVisualDiff";
import { WorkflowGraphPreview } from "./WorkflowGraphPreview";
import { useVersionHistoryStore, SaveType } from "../../stores/VersionHistoryStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useWorkflowVersions } from "../../serverState/useWorkflowVersions";
import ErrorBanner from "../support/ErrorBanner";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import { computeGraphDiff, GraphDiff } from "../../utils/graphDiff";
import { WorkflowVersion, Graph } from "../../stores/ApiTypes";
import { relativeTime } from "../../utils/formatDateAndTime";
import { formatDateTime } from "../../utils/formatUtils";
import {
  Caption,
  Chip,
  Dialog,
  EditorButton,
  EmptyState,
  FlexColumn,
  ListGroup,
  LoadingSpinner,
  Text,
  ToggleGroup,
  ToggleOption,
  Tooltip,
  SPACING,
  getSpacingPx,
  PanelHeader
} from "../ui_primitives";
import "./VersionHistoryPanel.css";

/** The workflow row's concurrency tokens after a restore. */
export interface RestoredWorkflowTokens {
  updated_at?: string | null;
  etag?: string | null;
}

interface VersionHistoryPanelProps {
  workflowId: string;
  onRestore: (
    version: WorkflowVersion,
    restored: RestoredWorkflowTokens
  ) => void | Promise<void>;
  onClose: () => void;
}

// Approximate byte size from JSON length (×2 for UTF-16) — cheaper than a Blob.
const getGraphSizeBytes = (graph: Graph): number => {
  try {
    return JSON.stringify(graph).length * 2;
  } catch {
    return 0;
  }
};

const getSaveTypeLabel = (saveType: SaveType, t: (key: string) => string): string => {
  switch (saveType) {
    case "manual":
      return t("versionHistory.saveType.manual");
    case "autosave":
      return t("versionHistory.saveType.auto");
    case "restore":
      return t("versionHistory.saveType.restored");
    case "checkpoint":
      return t("versionHistory.saveType.checkpoint");
    default:
      return saveType;
  }
};

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const getSaveType = (version: WorkflowVersion): SaveType => {
  if (version.save_type && ["manual", "autosave", "checkpoint", "restore"].includes(version.save_type)) {
    return version.save_type as SaveType;
  }
  if (!version.name) {return "autosave";}
  const lower = version.name.toLowerCase();
  if (lower.includes("manual")) {return "manual";}
  if (lower.includes("checkpoint")) {return "checkpoint";}
  if (lower.includes("restore")) {return "restore";}
  return "autosave";
};

export const VersionHistoryPanel: React.FC<VersionHistoryPanelProps> = ({
  workflowId,
  onRestore,
  onClose
}) => {
  const { t } = useTranslation("translation", { keyPrefix: "batch2_9" });
  const selectedVersionId = useVersionHistoryStore((state) => state.selectedVersionId);
  const compareVersionId = useVersionHistoryStore((state) => state.compareVersionId);
  const isCompareMode = useVersionHistoryStore((state) => state.isCompareMode);
  const setSelectedVersion = useVersionHistoryStore((state) => state.setSelectedVersion);
  const setCompareVersion = useVersionHistoryStore((state) => state.setCompareVersion);
  const setCompareMode = useVersionHistoryStore((state) => state.setCompareMode);
  const setHistoryPanelOpen = useVersionHistoryStore((state) => state.setHistoryPanelOpen);

  const {
    data: apiVersions,
    isLoading,
    error,
    restoreVersion,
    isRestoringVersion,
    deleteVersion
  } = useWorkflowVersions(workflowId);
  const queueWorkflowSave = useWorkflowManager(
    (state) => state.queueWorkflowSave
  );

  const [filterType, setFilterType] = useState<SaveType | "all">("all");
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [versionToDelete, setVersionToDelete] = useState<string | null>(null);

  const versions: Array<WorkflowVersion & { save_type: SaveType; size_bytes: number }> = useMemo(() => {
    if (!apiVersions?.versions) {
      return [];
    }
    let filtered = apiVersions.versions;
    if (filterType !== "all") {
      filtered = filtered.filter((v) => getSaveType(v) === filterType);
    }
    return filtered.map((v) => ({
      ...v,
      save_type: getSaveType(v),
      size_bytes: getGraphSizeBytes(v.graph)
    }));
  }, [apiVersions, filterType]);

  const selectedVersion = useMemo(
    () => versions.find((v) => v.id === selectedVersionId),
    [versions, selectedVersionId]
  );

  const compareVersion = useMemo(
    () => versions.find((v) => v.id === compareVersionId),
    [versions, compareVersionId]
  );

  const diff: GraphDiff | null = useMemo(() => {
    if (!selectedVersion || !compareVersion) {
      return null;
    }
    const [older, newer] =
      selectedVersion.version < compareVersion.version
        ? [selectedVersion, compareVersion]
        : [compareVersion, selectedVersion];

    return computeGraphDiff(older.graph, newer.graph);
  }, [selectedVersion, compareVersion]);

  const handleSelect = useCallback(
    (versionId: string) => {
      setSelectedVersion(
        selectedVersionId === versionId ? null : versionId
      );
    },
    [selectedVersionId, setSelectedVersion]
  );

  const handleCompare = useCallback(
    (versionId: string) => {
      if (!selectedVersionId) {
        setSelectedVersion(versionId);
      } else if (selectedVersionId === versionId) {
        setSelectedVersion(null);
      } else {
        setCompareVersion(versionId);
      }
    },
    [selectedVersionId, setSelectedVersion, setCompareVersion]
  );

  const handleDelete = useCallback((versionId: string) => {
    setVersionToDelete(versionId);
    setDeleteDialogOpen(true);
  }, []);

  const handleConfirmDelete = useCallback(async () => {
    if (versionToDelete) {
      try {
        await deleteVersion(versionToDelete);
        if (selectedVersionId === versionToDelete) {
          setSelectedVersion(null);
        }
        if (compareVersionId === versionToDelete) {
          setCompareVersion(null);
        }
      } catch (error) {
        console.error("Failed to delete version:", error);
        useNotificationStore.getState().addNotification({
          type: "error",
          alert: true,
          dismissable: true,
          content: error instanceof Error ? error.message : String(error)
        });
      }
    }
    setDeleteDialogOpen(false);
    setVersionToDelete(null);
  }, [
    versionToDelete,
    selectedVersionId,
    compareVersionId,
    setSelectedVersion,
    setCompareVersion,
    deleteVersion
  ]);

  const handleRestore = useCallback(
    async (version: WorkflowVersion) => {
      try {
        // The restore rewrites the workflow row, so it waits for any save in
        // flight and holds external-change notices until the editor adopts
        // the restored row's tokens: its own echo is not a conflict.
        await queueWorkflowSave(workflowId, async () => {
          const restored = await restoreVersion(version.version);
          await onRestore(version, restored);
          return restored.etag ?? undefined;
        });
        setHistoryPanelOpen(false);
      } catch (error) {
        console.error("Failed to restore version:", error);
        useNotificationStore.getState().addNotification({
          type: "error",
          alert: true,
          dismissable: true,
          content: error instanceof Error ? error.message : String(error)
        });
      }
    },
    [
      queueWorkflowSave,
      workflowId,
      restoreVersion,
      onRestore,
      setHistoryPanelOpen
    ]
  );

  const handleFilterChange = useCallback(
    (
      _event: React.MouseEvent<HTMLElement>,
      newFilter: SaveType | "all" | null
    ) => {
      if (newFilter !== null) {
        setFilterType(newFilter);
      }
    },
    []
  );

  const handleToggleCompareMode = useCallback(() => {
    setCompareMode(!isCompareMode);
    if (isCompareMode) {
      setCompareVersion(null);
    }
  }, [isCompareMode, setCompareMode, setCompareVersion]);

  const handleClearComparison = useCallback(() => {
    setSelectedVersion(null);
    setCompareVersion(null);
    setCompareMode(false);
  }, [setSelectedVersion, setCompareVersion, setCompareMode]);

  const handleCloseDeleteDialog = useCallback(() => {
    setDeleteDialogOpen(false);
  }, []);

  if (isLoading) {
    return (
      <div
        style={{
          backgroundColor: "var(--palette-background-default)",
          width: "100%",
          height: "100%",
          padding: getSpacingPx(SPACING.xxl)
        }}
      >
        <FlexColumn align="center" justify="center" fullHeight>
          <LoadingSpinner size="medium" text={t("versionHistory.loading")} />
        </FlexColumn>
      </div>
    );
  }

  if (error) {
    return (
      <FlexColumn
        className="nt-web-version-history-panel-d91aba-sx-1"
      >
        <PanelHeader title={t("versionHistory.title")} onClose={onClose} />
        <ErrorBanner
          report={{
            source: "operation-failure",
            summary: t("versionHistory.loadError"),
            errorText: String(error)
          }}
        >
          {t("versionHistory.loadError")}: {String(error)}
        </ErrorBanner>
      </FlexColumn>
    );
  }

  return (
    <div
      className="version-history-panel"
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden"
      }}
    >
      <PanelHeader
        title={t("versionHistory.title")}
        count={versions.length}
        actions={
          <>
            {isCompareMode && (selectedVersionId || compareVersionId) && (
              <EditorButton
                density="compact"
                variant="text"
                onClick={handleClearComparison}
                className="nt-web-version-history-panel-d91aba-sx-2"
              >
                {t("versionHistory.clear")}
              </EditorButton>
            )}
            <Tooltip title={t("versionHistory.compareTooltip")}>
              <EditorButton
                density="compact"
                variant={isCompareMode ? "contained" : "text"}
                onClick={handleToggleCompareMode}
                className={`nt-web-version-history-panel-d91aba-sx-2${isCompareMode ? "" : " nt-version-history-compare-inactive"}`}
              >
                <CompareIcon className="nt-web-version-history-panel-d91aba-sx-3" />
                {t("versionHistory.compare")}
              </EditorButton>
            </Tooltip>
          </>
        }
        onClose={onClose}
      >
        <ToggleGroup
          value={filterType}
          exclusive
          onChange={handleFilterChange}
          compact
          aria-label={t("versionHistory.filterLabel")}
        >
          <ToggleOption value="all" aria-label={t("versionHistory.filterAll")}>{t("versionHistory.filterAll")}</ToggleOption>
          <ToggleOption value="manual" aria-label={t("versionHistory.filterManual")}>{t("versionHistory.filterManual")}</ToggleOption>
          <ToggleOption value="autosave" aria-label={t("versionHistory.filterAuto")}>{t("versionHistory.filterAuto")}</ToggleOption>
        </ToggleGroup>
      </PanelHeader>

      {isCompareMode && !compareVersionId && (
        <div style={{
          padding: `${getSpacingPx(SPACING.xs)} ${getSpacingPx(SPACING.lg)}`,
          backgroundColor: "rgba(var(--palette-info-mainChannel) / 0.08)"
        }}>
          <Caption size="smaller" color="primary">
            {!selectedVersionId
              ? t("versionHistory.selectFirst")
              : t("versionHistory.selectSecond")}
          </Caption>
        </div>
      )}

      <div
        style={{
          flex: 1,
          display: "flex",
          minHeight: 0,
          overflow: "hidden"
        }}
      >
        <div
          className="version-list-pane"
          style={{
            width: 360,
            flexShrink: 0,
            borderRight: "1px solid var(--palette-divider)",
            overflowY: "auto",
            overflowX: "hidden"
          }}
        >
          {versions.length === 0 ? (
            <EmptyState
              size="small"
              title={t("versionHistory.emptyTitle")}
              description={t("versionHistory.emptyDescription")}
            />
          ) : (
            <ListGroup compact flush className="nt-web-version-history-panel-d91aba-sx-4">
              {versions.map((version) => (
                <VersionListItem
                  key={version.id}
                  version={version}
                  isSelected={selectedVersionId === version.id}
                  isCompareTarget={compareVersionId === version.id}
                  compareMode={isCompareMode}
                  onSelect={handleSelect}
                  onRestore={handleRestore}
                  onDelete={handleDelete}
                  onCompare={handleCompare}
                  isRestoring={isRestoringVersion}
                />
              ))}
            </ListGroup>
          )}
        </div>

        <div
          className="version-preview-pane"
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "auto",
            padding: `${getSpacingPx(SPACING.xl)} ${getSpacingPx(SPACING.xxl)}` // was 16px 20px
          }}
        >
          {diff && selectedVersion && compareVersion ? (
            <FlexColumn gap={2} fullHeight>
              <div>
                <Caption size="smaller" color="muted" className="nt-web-version-history-panel-d91aba-sx-5">
                  Comparing v{Math.min(selectedVersion.version, compareVersion.version)}
                  {" "}↔{" "}
                  v{Math.max(selectedVersion.version, compareVersion.version)}
                </Caption>
              </div>
              <GraphVisualDiff
                diff={diff}
                oldGraph={
                  compareVersion.version < selectedVersion.version
                    ? compareVersion.graph
                    : selectedVersion.graph
                }
                newGraph={
                  compareVersion.version < selectedVersion.version
                    ? selectedVersion.graph
                    : compareVersion.graph
                }
                width={640}
                height={320}
              />
              <VersionDiff
                diff={diff}
                oldVersionNumber={Math.min(
                  selectedVersion.version,
                  compareVersion.version
                )}
                newVersionNumber={Math.max(
                  selectedVersion.version,
                  compareVersion.version
                )}
              />
            </FlexColumn>
          ) : selectedVersion ? (
            <FlexColumn gap={2}>
              <div style={{ display: "flex", alignItems: "baseline", gap: getSpacingPx(SPACING.md), flexWrap: "wrap" }}>
                <Text size="big" weight={600}>
                  v{selectedVersion.version}</Text>
                <Chip
                  label={getSaveTypeLabel(selectedVersion.save_type, t)}
                  size="small"
                  variant="outlined"
                />
                {selectedVersion.created_at && (
                  <Caption size="smaller" color="secondary">
                    {formatDateTime(new Date(selectedVersion.created_at))}
                    {" · "}
                    {relativeTime(new Date(selectedVersion.created_at))}
                  </Caption>
                )}
                <Caption size="smaller" color="muted" className="nt-web-version-history-panel-d91aba-sx-6">
                  {formatBytes(selectedVersion.size_bytes)}
                </Caption>
              </div>

              {(selectedVersion.name || selectedVersion.description) && (
                <FlexColumn gap={0.5}>
                  {selectedVersion.name && (
                    <Text size="small" weight={500}>
                      {selectedVersion.name}
                    </Text>
                  )}
                  {selectedVersion.description && (
                    <Caption size="small" color="secondary">
                      {selectedVersion.description}
                    </Caption>
                  )}
                </FlexColumn>
              )}

              <WorkflowGraphPreview
                graph={selectedVersion.graph}
                workflowId={workflowId}
                width="100%"
                height={320}
              />

              <div style={{ display: "flex", gap: getSpacingPx(SPACING.md), marginTop: getSpacingPx(SPACING.md) }}>
                <EditorButton
                  density="compact"
                  variant="contained"
                  onClick={() => handleRestore(selectedVersion)}
                  loading={isRestoringVersion}
                >
                  {t("versionHistory.restore")}
                </EditorButton>
                <EditorButton
                  density="compact"
                  variant="text"
                  onClick={() => handleDelete(selectedVersion.id)}
                  className="nt-web-version-history-panel-d91aba-sx-7"
                >
                  {t("versionHistory.delete")}
                </EditorButton>
              </div>
            </FlexColumn>
          ) : (
            <FlexColumn
              align="center"
              justify="center"
              fullHeight
              gap={1}
              className="nt-web-version-history-panel-d91aba-sx-8"
            >
              <Text color="secondary">
                {t("versionHistory.selectToPreview")}
              </Text>
              <Caption size="smaller" color="muted">
                {isCompareMode
                  ? t("versionHistory.pickTwo")
                  : t("versionHistory.clickEntry")}
              </Caption>
            </FlexColumn>
          )}
        </div>
      </div>

      <Dialog
        open={deleteDialogOpen}
        onClose={handleCloseDeleteDialog}
        title={t("versionHistory.deleteTitle")}
        onConfirm={handleConfirmDelete}
        confirmText={t("versionHistory.delete")}
        destructive
      >
        <Text color="secondary">{t("versionHistory.deleteWarning")}</Text>
      </Dialog>
    </div>
  );
};

export default memo(VersionHistoryPanel);
