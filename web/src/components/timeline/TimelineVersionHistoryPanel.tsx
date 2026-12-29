/** @jsxImportSource @emotion/react */
/**
 * TimelineVersionHistoryPanel
 *
 * Version history for the open timeline sequence, mounted as the "History" tab
 * of the editor's inspector region (alongside Inspector and Assistant).
 *
 * Lists snapshots newest first with their save type, name, age, and canvas
 * settings, and offers three actions: save a manual snapshot, restore one, and
 * delete one. Restoring rewrites the sequence server-side (after snapshotting
 * what it overwrites), so it also reloads the editor's store from the response
 * — see `applyTimelineSequenceToStore`.
 *
 * Deliberately no diff/compare view: a timeline document has no useful textual
 * diff, and the metadata plus a restore is what the history is for.
 */

import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import React, { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  useTimelineStoreApi,
  type TimelineStoreState
} from "../../stores/timeline/TimelineStore";
import { saveTimelineThroughEditor } from "../../stores/timeline/timelineSaveRegistry";
import { useNotificationStore } from "../../stores/NotificationStore";
import { applyTimelineSequenceToStore } from "../../hooks/timeline/useLoadTimelineIntoStore";
import {
  useTimelineVersions,
  type TimelineVersionListItem,
  type TimelineVersionSaveType
} from "../../serverState/useTimelineVersions";
import { relativeTime } from "../../utils/formatDateAndTime";
import { notifyMutationError } from "../../utils/notifyMutationError";
import ErrorBanner from "../support/ErrorBanner";
import {
  AlertBanner,
  Button,
  Caption,
  Chip,
  Dialog,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  ScrollArea,
  Text,
  TextInput,
  BORDER_RADIUS,
  MOTION,
  SPACING,
  getSpacingPx,
  PanelHeader
} from "../ui_primitives";

const hasTimelineDocumentChanged = (
  next: TimelineStoreState,
  prev: TimelineStoreState
): boolean =>
  next.clips !== prev.clips ||
  next.tracks !== prev.tracks ||
  next.trackFolders !== prev.trackFolders ||
  next.markers !== prev.markers ||
  next.mediaTracks !== prev.mediaTracks ||
  next.durationMs !== prev.durationMs ||
  next.fps !== prev.fps ||
  next.width !== prev.width ||
  next.height !== prev.height ||
  next.tempo !== prev.tempo ||
  next.music !== prev.music ||
  next.master !== prev.master ||
  next.camera2d !== prev.camera2d ||
  next.setup !== prev.setup ||
  next.scriptEnabled !== prev.scriptEnabled;



const SAVE_TYPE_COLOR = {
  manual: "primary",
  autosave: "default",
  restore: "info"
} satisfies Record<TimelineVersionSaveType, "primary" | "default" | "info">;

const listStyles = (theme: Theme) =>
  css({
    ".version-row": {
      padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.lg)}`,
      borderBottom: `1px solid ${theme.vars.palette.divider}`,
      transition: MOTION.background,
      "&:hover": {
        backgroundColor: theme.vars.palette.action.hover
      },
      "&:hover .version-actions, &:focus-within .version-actions": {
        opacity: 1
      }
    },
    ".version-actions": {
      opacity: 0,
      transition: MOTION.fast,
      borderRadius: BORDER_RADIUS.sm
    }
  });

interface VersionRowProps {
  version: TimelineVersionListItem;
  busy: boolean;
  onRestore: (version: TimelineVersionListItem) => void;
  onDelete: (version: TimelineVersionListItem) => void;
}

const VersionRow: React.FC<VersionRowProps> = memo(
  ({ version, busy, onRestore, onDelete }) => {
    const { t } = useTranslation();
    const handleRestore = useCallback(
      () => onRestore(version),
      [onRestore, version]
    );
    const handleDelete = useCallback(
      () => onDelete(version),
      [onDelete, version]
    );

    return (
      <FlexColumn className="version-row" gap={0.5} fullWidth>
        <FlexRow gap={1} align="center" fullWidth>
          <Text size="small" weight={600}>
            v{version.version}
          </Text>
          <Chip
            label={t(`i18n-next3.timeline.history.saveTypes.${version.saveType}`)}
            color={SAVE_TYPE_COLOR[version.saveType]}
            compact
            size="small"
          />
          {version.name ? (
            <Text size="small" color="secondary">
              {version.name}
            </Text>
          ) : null}
          <FlexRow
            className="version-actions"
            gap={0.5}
            align="center"
            sx={{ marginLeft: "auto" }}
          >
            <EditorButton
              density="compact"
              variant="text"
              disabled={busy}
              onClick={handleRestore}
              aria-label={t("i18n-next3.timeline.history.restoreVersionLabel", { version: version.version })}
            >
              {t("i18n-next3.timeline.history.restore")}
            </EditorButton>
            <EditorButton
              density="compact"
              variant="text"
              disabled={busy}
              onClick={handleDelete}
              aria-label={t("i18n-next3.timeline.history.deleteVersionLabel", { version: version.version })}
              sx={{ color: "text.secondary" }}
            >
              {t("i18n-next3.timeline.history.delete")}
            </EditorButton>
          </FlexRow>
        </FlexRow>
        <Caption size="smaller" color="muted">
          {relativeTime(version.createdAt)}
          {" · "}
          {new Date(version.createdAt).toLocaleString()}
          {" · "}
          {version.width}×{version.height} @ {version.fps}fps
        </Caption>
      </FlexColumn>
    );
  }
);
VersionRow.displayName = "VersionRow";

interface TimelineVersionHistoryPanelProps {
  /** Sequence whose history is shown. */
  sequenceId: string | null | undefined;
}

export const TimelineVersionHistoryPanel: React.FC<
  TimelineVersionHistoryPanelProps
> = ({ sequenceId }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const store = useTimelineStoreApi();
  const {
    versions,
    isLoading,
    error,
    createVersion,
    restoreVersion,
    deleteVersion,
    isCreatingVersion,
    isRestoringVersion,
    isDeletingVersion
  } = useTimelineVersions(sequenceId);

  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [restoreTarget, setRestoreTarget] =
    useState<TimelineVersionListItem | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<TimelineVersionListItem | null>(null);
  const [restoringLocally, setRestoringLocally] = useState(false);
  const [deferredRestore, setDeferredRestore] = useState<{
    version: number;
    sequence: Awaited<ReturnType<typeof restoreVersion>>;
  } | null>(null);
  const restoringRef = useRef(false);

  const busy = isRestoringVersion || isDeletingVersion || restoringLocally;

  const openSaveDialog = useCallback(() => {
    setSaveName("");
    setSaveDialogOpen(true);
  }, []);
  const closeSaveDialog = useCallback(() => setSaveDialogOpen(false), []);

  const handleSaveNameChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) =>
      setSaveName(event.target.value),
    []
  );

  // The server snapshots its own row, so pending local edits must reach it
  // first. False means they did not, and the caller must stop.
  const flushPendingEdits = useCallback(
    async (action: string): Promise<boolean> => {
      if (!sequenceId) return true;
      const queued = saveTimelineThroughEditor(sequenceId);
      if (!queued) return true;
      const result = await queued;
      if (result.ok) return true;
      notifyMutationError(action, new Error(result.error));
      return false;
    },
    [sequenceId]
  );

  const handleConfirmSave = useCallback(async () => {
    setSaveDialogOpen(false);
    try {
      if (!(await flushPendingEdits(t("i18n-next3.timeline.history.saveAction")))) return;
      await createVersion(saveName);
    } catch (err) {
      notifyMutationError(t("i18n-next3.timeline.history.saveAction"), err);
    }
  }, [createVersion, flushPendingEdits, saveName]);

  const handleConfirmRestore = useCallback(async () => {
    const target = restoreTarget;
    setRestoreTarget(null);
    if (!target || restoringRef.current) return;
    restoringRef.current = true;
    setRestoringLocally(true);
    setDeferredRestore(null);

    let editGeneration = 0;
    const unsubscribe = store.subscribe((next, prev) => {
      if (hasTimelineDocumentChanged(next, prev)) {
        editGeneration += 1;
      }
    });
    const startGeneration = editGeneration;

    try {
      if (!(await flushPendingEdits(t("i18n-next3.timeline.history.restoreAction")))) return;
      if (editGeneration !== startGeneration) {
        useNotificationStore.getState().addNotification({
          type: "warning",
          alert: true,
          dismissable: true,
          content: `Restore of v${target.version} was cancelled because the timeline was edited while saving.`
        });
        return;
      }
      const restored = await restoreVersion(target.version);
      if (editGeneration !== startGeneration) {
        setDeferredRestore({ version: target.version, sequence: restored });
        useNotificationStore.getState().addNotification({
          type: "warning",
          alert: true,
          dismissable: true,
          content: `Timeline edits were made while restoring v${target.version}. Your edits and undo history were preserved.`
        });
        return;
      }
      // The editor holds the pre-restore document in memory and autosaves it
      // 750 ms after any change; without this the next flush would PATCH the
      // stale state straight back over the restore.
      applyTimelineSequenceToStore(store, restored);
    } catch (err) {
      notifyMutationError(t("i18n-next3.timeline.history.restoreAction"), err);
    } finally {
      unsubscribe();
      restoringRef.current = false;
      setRestoringLocally(false);
    }
  }, [flushPendingEdits, restoreTarget, restoreVersion, store, t]);

  const handleApplyDeferredRestore = useCallback(() => {
    if (!deferredRestore) return;
    applyTimelineSequenceToStore(store, deferredRestore.sequence);
    setDeferredRestore(null);
  }, [deferredRestore, store]);

  const handleKeepLocalEdits = useCallback(() => {
    setDeferredRestore(null);
  }, []);

  const handleConfirmDelete = useCallback(async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    try {
      await deleteVersion(target.version);
    } catch (err) {
      notifyMutationError(t("i18n-next3.timeline.history.deleteAction"), err);
    }
  }, [deleteTarget, deleteVersion]);

  const clearRestoreTarget = useCallback(() => setRestoreTarget(null), []);
  const clearDeleteTarget = useCallback(() => setDeleteTarget(null), []);

  // Newest first. The server orders by version already; sorting here keeps the
  // panel correct regardless of the order it is handed.
  const ordered = useMemo(
    () => [...versions].sort((a, b) => b.version - a.version),
    [versions]
  );

  const toolbarActions = useMemo(
    () => (
      <EditorButton
        density="compact"
        variant="contained"
        onClick={openSaveDialog}
        disabled={!sequenceId}
        loading={isCreatingVersion}
      >
        {isCreatingVersion ? t("i18n-next3.timeline.history.saving") : t("i18n-next3.timeline.history.saveVersion")}
      </EditorButton>
    ),
    [openSaveDialog, sequenceId, isCreatingVersion]
  );

  return (
    <FlexColumn fullWidth fullHeight sx={{ minHeight: 0, overflow: "hidden" }}>
      <PanelHeader
        title={t("i18n-next3.timeline.history.title")}
        count={ordered.length}
        actions={toolbarActions}
      />

      {deferredRestore && (
        <AlertBanner
          severity="warning"
          compact
          action={
            <FlexRow gap={SPACING.xs} align="center">
              <Button
                size="small"
                variant="outlined"
                onClick={handleKeepLocalEdits}
              >
                Keep my edits
              </Button>
              <Button
                size="small"
                variant="contained"
                onClick={handleApplyDeferredRestore}
              >
                {`Apply v${deferredRestore.version}`}
              </Button>
            </FlexRow>
          }
        >
          {`Edits were made while restoring v${deferredRestore.version}. Apply the restored version or keep your edits.`}
        </AlertBanner>
      )}

      <ScrollArea css={listStyles(theme)} sx={{ flex: 1, minHeight: 0 }}>
        {isLoading ? (
          <FlexColumn align="center" justify="center" sx={{ py: 4 }}>
            <LoadingSpinner size="small" text={t("i18n-next3.timeline.history.loading")} />
          </FlexColumn>
        ) : error ? (
          <FlexColumn gap={0.5} sx={{ p: 2 }}>
            <ErrorBanner
              title={t("i18n-next3.timeline.history.loadError")}
              report={{
                source: "operation-failure",
                summary: "Timeline versions failed to load",
                errorText: error instanceof Error ? error.message : String(error)
              }}
            >
              {error instanceof Error ? error.message : String(error)}
            </ErrorBanner>
          </FlexColumn>
        ) : ordered.length === 0 ? (
          <FlexColumn align="center" sx={{ py: 4, px: 2 }}>
            <EmptyState
              title={t("i18n-next3.timeline.history.emptyTitle")}
              description={t("i18n-next3.timeline.history.emptyDescription")}
            />
          </FlexColumn>
        ) : (
          ordered.map((version) => (
            <VersionRow
              key={version.id}
              version={version}
              busy={busy}
              onRestore={setRestoreTarget}
              onDelete={setDeleteTarget}
            />
          ))
        )}
      </ScrollArea>

      <Dialog
        open={saveDialogOpen}
        onClose={closeSaveDialog}
        title={t("i18n-next3.timeline.history.saveDialogTitle")}
        onConfirm={handleConfirmSave}
        confirmText={t("i18n-next3.timeline.history.saveVersion")}
      >
        <FlexColumn gap={SPACING.xs}>
          <TextInput
            label={t("i18n-next3.timeline.history.nameLabel")}
            value={saveName}
            onChange={handleSaveNameChange}
            size="small"
            autoFocus
          />
          <Caption size="smaller" color="secondary">
            {t("i18n-next3.timeline.history.snapshotHelp")}
          </Caption>
        </FlexColumn>
      </Dialog>

      <Dialog
        open={restoreTarget !== null}
        onClose={clearRestoreTarget}
        title={
          restoreTarget ? t("i18n-next3.timeline.history.restoreVersionQuestion", { version: restoreTarget.version }) : t("i18n-next3.timeline.history.restoreQuestion")
        }
        onConfirm={handleConfirmRestore}
        confirmText={t("i18n-next3.timeline.history.restore")}
        maxWidth="xs"
      >
        <FlexColumn gap={SPACING.xs}>
          <Text color="secondary">
            {t("i18n-next3.timeline.history.restoreDescription")}
          </Text>
          <Caption size="smaller" color="muted">
            {t("i18n-next3.timeline.history.restoreHelp")}
          </Caption>
        </FlexColumn>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onClose={clearDeleteTarget}
        title={deleteTarget ? t("i18n-next3.timeline.history.deleteVersionQuestion", { version: deleteTarget.version }) : t("i18n-next3.timeline.history.deleteQuestion")}
        onConfirm={handleConfirmDelete}
        confirmText={t("i18n-next3.timeline.history.delete")}
        destructive
      >
        <Text color="secondary">{t("i18n-next3.timeline.history.deleteWarning")}</Text>
      </Dialog>
    </FlexColumn>
  );
};

TimelineVersionHistoryPanel.displayName = "TimelineVersionHistoryPanel";

export default memo(TimelineVersionHistoryPanel);
