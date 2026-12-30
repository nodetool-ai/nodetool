/** @jsxImportSource @emotion/react */
/**
 * CodePanel — the timeline editor's "Code" tab.
 *
 * A timeline can carry the sandbox-timeline JS script that baked its scenes
 * (`trpc.timeline.code.*`, see `serverState/useTimelineCode.ts`). This panel
 * shows that source, lets it be edited and rebaked, and lists each scene the
 * code produced with a badge for the ones edited on the timeline since the
 * last bake.
 *
 * A scene edited on the timeline conflicts with a rebake that would overwrite
 * it — `set`/`rebake` keep the edited scene and report it as a conflict
 * instead of silently discarding the edit. The conflict list offers, per
 * scene: overwrite it from code (force-rebake just that scene) or detach it
 * (drop it from code's control so it never conflicts again).
 *
 * A timeline with no embedded code shows a short empty state instead of an
 * editor — this panel edits existing authoring code, it does not write a
 * timeline's first script.
 */

import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import ErrorBanner from "../../../components/support/ErrorBanner";
import {
  AlertBanner,
  Chip,
  ConflictBanner,
  type ConflictBannerConflict,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  ScrollArea,
  Text,
  BORDER_RADIUS,
  SPACING,
  getSpacingPx,
  PanelHeader
} from "../../../components/ui_primitives";
import { useMonacoEditor } from "../../../hooks/editor/useMonacoEditor";
import { useTimelineStore } from "../TimelineStore";
import {
  useTimelineUIStore,
  useTimelineUIStoreApi
} from "../TimelineUIStore";
import {
  useTimelineCode,
  type TimelineCodeBakeResult,
  type TimelineCodeScene
} from "../../../serverState/useTimelineCode";
import { useDocumentDraftStore } from "../../../stores/DocumentDraftStore";
import { notifyMutationError } from "../../../utils/notifyMutationError";

const editorBoxStyles = (theme: Theme) =>
  css({
    flex: 1,
    minHeight: 0,
    border: `1px solid ${theme.vars.palette.divider}`,
    borderRadius: BORDER_RADIUS.sm,
    overflow: "hidden"
  });

const sceneRowStyles = (theme: Theme) =>
  css({
    padding: `${getSpacingPx(SPACING.sm)} ${getSpacingPx(SPACING.md)}`,
    borderBottom: `1px solid ${theme.vars.palette.divider}`,
    cursor: "pointer",
    "&:hover": {
      backgroundColor: theme.vars.palette.action.hover
    }
  });

const SceneRow: React.FC<{
  scene: TimelineCodeScene;
  onSelect: (groupId: string) => void;
}> = memo(({ scene, onSelect }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const handleClick = useCallback(
    () => onSelect(scene.groupId),
    [onSelect, scene.groupId]
  );
  return (
    <FlexRow
      css={sceneRowStyles(theme)}
      align="center"
      justify="space-between"
      gap={1}
      onClick={handleClick}
      role="button"
      tabIndex={0}
      aria-label={t("timeline.code.selectScene", { name: scene.name })}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          handleClick();
        }
      }}
    >
      <Text size="small" noWrap>
        {scene.name}
      </Text>
      {scene.edited && (
        <Chip label={t("timeline.code.edited")} compact color="warning" size="small" />
      )}
    </FlexRow>
  );
});
SceneRow.displayName = "SceneRow";

const emptyBakeResult: TimelineCodeBakeResult = {
  timeline_id: "",
  errors: [],
  warnings: [],
  conflicts: [],
  scenes: []
};

export const CodePanel: React.FC = memo(() => {
  const { t } = useTranslation();
  const theme = useTheme();
  const sequenceId = useTimelineStore((s) => s.sequenceId);
  const clips = useTimelineStore((s) => s.clips);
  const uiStoreApi = useTimelineUIStoreApi();
  const setCodePanelDirty = useTimelineUIStore((s) => s.setCodePanelDirty);

  const {
    data,
    isLoading,
    error,
    setCode,
    isSettingCode,
    rebake,
    detachScenes,
    isDetaching
  } = useTimelineCode(sequenceId);

  const baselineCode = data?.code ?? "";
  const hasCode = baselineCode.length > 0;

  const draft = useDocumentDraftStore((state) =>
    sequenceId ? state.codeDrafts[sequenceId] : undefined
  );
  const setCodeDraft = useDocumentDraftStore((state) => state.setCodeDraft);
  const draftCode = draft?.code ?? baselineCode;
  const dirty = draft?.dirty ?? false;
  const writtenCode = draft?.writtenCode ?? null;
  const [bakeResult, setBakeResult] =
    useState<TimelineCodeBakeResult>(emptyBakeResult);

  useEffect(() => {
    if (!sequenceId) return;
    if (writtenCode !== null) {
      if (baselineCode !== writtenCode) return;
      setCodeDraft(sequenceId, {
        code: draftCode,
        dirty: draftCode !== baselineCode,
        writtenCode: null
      });
    } else if (!dirty && draftCode !== baselineCode) {
      setCodeDraft(sequenceId, {
        code: baselineCode,
        dirty: false,
        writtenCode: null
      });
    }
  }, [sequenceId, baselineCode, dirty, draftCode, writtenCode, setCodeDraft]);

  useEffect(() => {
    setCodePanelDirty(dirty);
  }, [dirty, setCodePanelDirty]);

  const { MonacoEditor, monacoLoadError, isMonacoLoading, loadMonacoIfNeeded } =
    useMonacoEditor();
  useEffect(() => {
    if (hasCode) void loadMonacoIfNeeded();
  }, [hasCode, loadMonacoIfNeeded]);

  const handleChange = useCallback(
    (next?: string) => {
      const value = next ?? "";
      if (sequenceId)
        setCodeDraft(sequenceId, {
          code: value,
          dirty: value !== baselineCode,
          writtenCode
        });
    },
    [baselineCode, sequenceId, setCodeDraft, writtenCode]
  );

  const scenes = data?.scenes ?? bakeResult.scenes;

  const handleRebake = useCallback(async () => {
    if (!sequenceId) return;
    const sent = draftCode;
    try {
      const result = await setCode({ code: sent });
      setBakeResult(result);
      // A bake that returns errors wrote nothing. Keep the draft to fix it.
      if (result.errors.length === 0) {
        const latest = useDocumentDraftStore.getState().codeDrafts[sequenceId];
        if (!latest) {
          return;
        }
        setCodeDraft(sequenceId, {
          code: latest.code,
          dirty: true,
          writtenCode: sent
        });
      }
    } catch (err) {
      notifyMutationError(t("timeline.code.rebakeError"), err);
    }
  }, [sequenceId, draftCode, setCode, setCodeDraft, t]);

  const handleOverwriteScene = useCallback(
    async (scene: string) => {
      try {
        const result = await rebake({ force: [scene] });
        setBakeResult(result);
      } catch (err) {
        notifyMutationError(t("timeline.code.overwriteError"), err);
      }
    },
    [rebake, t]
  );

  const handleDetachScene = useCallback(
    async (scene: string) => {
      try {
        await detachScenes([scene]);
        setBakeResult((current) => ({
          ...current,
          conflicts: current.conflicts.filter((c) => c.scene !== scene)
        }));
      } catch (err) {
        notifyMutationError(t("timeline.code.detachError"), err);
      }
    },
    [detachScenes, t]
  );

  const handleSelectScene = useCallback(
    (groupId: string) => {
      const clip = clips.find((c) => c.id === groupId);
      if (!clip) return;
      uiStoreApi.getState().selectClip(groupId);
      uiStoreApi.getState().revealAt(clip.startMs);
    },
    [clips, uiStoreApi]
  );

  const conflictRows: ConflictBannerConflict[] = useMemo(
    () =>
      bakeResult.conflicts.map((conflict) => ({
        unitId: conflict.scene,
        label: t("timeline.code.conflict", { name: conflict.scene, reason: conflict.reason })
      })),
    [bakeResult.conflicts, t]
  );

  const toolbarActions = useMemo(
    () =>
      hasCode ? (
        <EditorButton
          density="compact"
          variant="contained"
          onClick={handleRebake}
          disabled={!sequenceId || isSettingCode || !dirty}
        >
          {isSettingCode ? t("timeline.code.rebaking") : t("timeline.code.rebake")}
        </EditorButton>
      ) : null,
    [hasCode, handleRebake, sequenceId, isSettingCode, dirty, t]
  );

  if (isLoading) {
    return (
      <FlexColumn align="center" justify="center" fullHeight sx={{ flex: 1 }}>
        <LoadingSpinner size="small" text={t("timeline.code.loading")} />
      </FlexColumn>
    );
  }

  if (error) {
    return (
      <FlexColumn gap={SPACING.micro} sx={{ p: SPACING.md }}>
        <ErrorBanner
          title={t("timeline.code.loadErrorTitle")}
          report={{
            source: "operation-failure",
            summary: t("timeline.code.loadErrorSummary"),
            errorText: error instanceof Error ? error.message : String(error)
          }}
        >
          {error instanceof Error ? error.message : String(error)}
        </ErrorBanner>
      </FlexColumn>
    );
  }

  if (!hasCode) {
    return (
      <FlexColumn
        align="center"
        justify="center"
        fullHeight
        sx={{ flex: 1, px: SPACING.md }}
      >
        <EmptyState
          title={t("timeline.code.noCodeTitle")}
          description={t("timeline.code.noCodeDescription")}
        />
      </FlexColumn>
    );
  }

  return (
    <FlexColumn fullWidth fullHeight sx={{ minHeight: 0, overflow: "hidden" }}>
      <PanelHeader
        title={t("timeline.code.title")}
        count={scenes.length || undefined}
        actions={toolbarActions}
      />
      <ScrollArea sx={{ flex: "0 0 auto", maxHeight: "40%" }}>
        {bakeResult.errors.length > 0 && (
          <ErrorBanner
            compact
            sx={{ m: SPACING.sm }}
            report={{
              source: "operation-failure",
              summary: "Timeline code bake failed",
              errorText: bakeResult.errors.join("\n")
            }}
          >
            {bakeResult.errors.join("\n")}
          </ErrorBanner>
        )}
        {bakeResult.warnings.length > 0 && (
          <AlertBanner severity="warning" compact sx={{ m: SPACING.sm }}>
            {bakeResult.warnings.join("\n")}
          </AlertBanner>
        )}
        {conflictRows.length > 0 && (
          <ConflictBanner
            sx={{ m: SPACING.sm }}
            conflicts={conflictRows}
            acceptLabel={t("timeline.code.overwriteWithCode")}
            discardLabel={t("timeline.code.detach")}
            onAccept={handleOverwriteScene}
            onDiscard={handleDetachScene}
          />
        )}
        {scenes.length > 0 && (
          <FlexColumn fullWidth>
            {scenes.map((scene) => (
              <SceneRow
                key={scene.groupId}
                scene={scene}
                onSelect={handleSelectScene}
              />
            ))}
          </FlexColumn>
        )}
      </ScrollArea>
      <FlexColumn css={editorBoxStyles(theme)} sx={{ m: SPACING.sm }}>
        {MonacoEditor ? (
          <MonacoEditor
            value={draftCode}
            onChange={handleChange}
            language="javascript"
            theme="vs-dark"
            width="100%"
            height="100%"
            options={{
              minimap: { enabled: false },
              automaticLayout: true,
              scrollBeyondLastLine: false,
              tabSize: 2,
              readOnly: isSettingCode || isDetaching
            }}
          />
        ) : monacoLoadError ? (
          <ErrorBanner
            report={{
              source: "panel-crash",
              summary: t("timeline.code.editorStartError"),
              errorText: monacoLoadError
            }}
          >
            {monacoLoadError}
          </ErrorBanner>
        ) : isMonacoLoading ? (
          <LoadingSpinner />
        ) : null}
      </FlexColumn>
    </FlexColumn>
  );
});

CodePanel.displayName = "CodePanel";

export default CodePanel;
