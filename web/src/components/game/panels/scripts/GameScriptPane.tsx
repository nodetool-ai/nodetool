import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GameBehavior } from "@nodetool-ai/protocol/game.js";
import { GAME_SCRIPT_LIFECYCLE_TYPES, GAME_SCRIPT_LIFECYCLE_TYPES_3D, GAME_SCRIPT_TYPES, GAME_SCRIPT_TYPES_3D, GAME_SCRIPT_WORLD_TYPES, GAME_SCRIPT_WORLD_TYPES_3D } from "@nodetool-ai/game-runtime";

import { CloseOutlinedIcon as CloseIcon, CodeIcon, PlayArrowIcon } from "@nodetool-ai/ui/icons";

import { useMonacoEditor } from "../../../../hooks/editor/useMonacoEditor";
import { AlertBanner, Box, Caption, ToolbarDivider, EditorButton, FlexColumn, FlexRow, LoadingSpinner, SPACING, ToolbarIconButton } from "../../../ui_primitives";
import ErrorBanner from "../../../support/ErrorBanner";
import DockPanelHeader from "../../../dock/DockPanelHeader";
import "./GameScriptPane.css";

interface GameScriptPaneProps {
  dimension?: "2d" | "3d";
  entityId: string;
  entityName: string;
  behaviorIndex: number;
  behavior: Extract<GameBehavior, { kind: "script" }>;
  error?: { message: string; tick: number } | null;
  onReplay?: () => void;
  onAskAssistant?: () => void;
  onRunTenSeconds?: () => void;
  runningTenSeconds?: boolean;
  runSummary?: string | null;
  runEntityStats?: readonly { entityId: string; durationMs: number; calls: number }[];
  onChange: (source: string) => void;
  onClose: () => void;
}

const NOTICE_SX = { flexShrink: 0, mx: SPACING.md, my: SPACING.xs };

export default function GameScriptPane({ dimension = "2d", entityId, entityName, behaviorIndex, behavior, error, onReplay, onAskAssistant, onRunTenSeconds,
  runningTenSeconds, runSummary, runEntityStats = [], onChange, onClose }: GameScriptPaneProps) {
  const { t } = useTranslation();
  const { MonacoEditor, monacoLoadError, isMonacoLoading, loadMonacoIfNeeded } = useMonacoEditor();
  const [source, setSource] = useState(behavior.source);
  const [conflict, setConflict] = useState(false);
  const sourceRef = useRef(source);
  const baselineRef = useRef(behavior.source);
  const key = `${entityId}:${behaviorIndex}`;

  useEffect(() => { void loadMonacoIfNeeded(); }, [loadMonacoIfNeeded]);
  useEffect(() => {
    if (sourceRef.current === baselineRef.current) {
      sourceRef.current = behavior.source;
      setSource(behavior.source);
      setConflict(false);
    } else if (sourceRef.current === behavior.source) {
      setConflict(false);
    } else {
      setConflict(true);
    }
    baselineRef.current = behavior.source;
  }, [behavior.source]);

  const options = useMemo(() => ({ minimap: { enabled: false }, automaticLayout: true,
    scrollBeyondLastLine: false, tabSize: 2 }), []);

  const limits = `${t("i18n-next26.game.scriptLength", { length: source.length, maxLength: 16384 })} · ${t("i18n-next26.game.scriptCommandLimit", { count: behavior.maxCommands })} · ${t("i18n-next26.game.scriptMillisecondsPerTick", { milliseconds: behavior.maxTickMs })}`;
  return (
    <FlexColumn className="nt-web-game-script-pane-53fa52-sx-1">
      <DockPanelHeader title={t("i18n-next26.game.scripts")} label={t("i18n-next26.game.scriptLabel", { entity: entityName || entityId, number: behaviorIndex + 1 })}
        icon={<CodeIcon className="nt-web-game-script-pane-53fa52-sx-2" />}>
        {onRunTenSeconds && <EditorButton startIcon={<PlayArrowIcon />} disabled={runningTenSeconds}
          onClick={onRunTenSeconds}>{runningTenSeconds ? t("i18n-next26.game.running") : t("i18n-next26.game.runTenSeconds")}</EditorButton>}
        {onRunTenSeconds && <ToolbarDivider />}
        <ToolbarIconButton icon={<CloseIcon fontSize="small" />} tooltip={t("i18n-next26.game.close")} onClick={onClose} />
      </DockPanelHeader>
      {conflict && <AlertBanner severity="warning" compact sx={NOTICE_SX} action={<FlexRow gap={SPACING.xs}>
        <EditorButton onClick={() => { sourceRef.current = behavior.source; setSource(behavior.source); setConflict(false); }}>{t("i18n-next26.game.useDraftVersion")}</EditorButton>
        <EditorButton onClick={() => { setConflict(false); onChange(sourceRef.current); }}>{t("i18n-next26.game.keepMyVersion")}</EditorButton>
      </FlexRow>}>{t("i18n-next26.game.scriptConflict")}</AlertBanner>}
      {/* The user's own script failed: no Report, it is not a NodeTool fault. */}
      {error && <AlertBanner severity="error" compact sx={NOTICE_SX} action={<FlexRow gap={SPACING.xs}>
        {onReplay && error.tick > 0 && <EditorButton onClick={onReplay}>{t("i18n-next26.game.replayToTick", { tick: error.tick - 1 })}</EditorButton>}
        {onAskAssistant && <EditorButton onClick={onAskAssistant}>{t("i18n-next26.game.askAssistant")}</EditorButton>}
      </FlexRow>}><Box component="span" className="nt-web-game-script-pane-53fa52-sx-3">{t("i18n-next101.game.script.tickError", { tick: error.tick, message: error.message })}</Box></AlertBanner>}
      <Box className="nt-web-game-script-pane-53fa52-sx-4">
        {MonacoEditor ? <MonacoEditor key={key} value={source} onChange={(value) => {
          const next = value ?? "";
          sourceRef.current = next;
          setSource(next);
          if (!conflict) { onChange(next); }
        }}
          onMount={() => {
            void import("monaco-editor/esm/vs/language/typescript/monaco.contribution.js").then((module) => {
              const { javascriptDefaults, ScriptTarget } = module as unknown as {
                javascriptDefaults: {
                  addExtraLib: (source: string, path: string) => void;
                  setCompilerOptions: (options: { allowJs: boolean; checkJs: boolean; noEmit: boolean; target: number }) => void;
                };
                ScriptTarget: { ES2020: number };
              };
              javascriptDefaults.addExtraLib(dimension === "3d"
                ? GAME_SCRIPT_TYPES_3D + GAME_SCRIPT_WORLD_TYPES_3D + GAME_SCRIPT_LIFECYCLE_TYPES_3D
                : GAME_SCRIPT_TYPES + GAME_SCRIPT_WORLD_TYPES + GAME_SCRIPT_LIFECYCLE_TYPES, "file:///native-game.d.ts");
              javascriptDefaults.setCompilerOptions({ allowJs: true, checkJs: true, noEmit: true, target: ScriptTarget.ES2020 });
            });
          }}
          language="javascript" theme="vs-dark" width="100%" height="100%" options={options} />
          : <FlexRow align="center" justify="center" className="nt-web-game-script-pane-53fa52-sx-5">
            {monacoLoadError ? <ErrorBanner report={{ source: "panel-crash", summary: t("i18n-next26.game.scripts"), errorText: monacoLoadError }}>{monacoLoadError}</ErrorBanner> : isMonacoLoading ? <LoadingSpinner size="small" /> : null}
          </FlexRow>}
      </Box>
      {runEntityStats.length > 0 && <FlexColumn component="ul" aria-label={t("i18n-next26.game.scriptTimeByEntity")} className="nt-web-game-script-pane-53fa52-sx-6">
        {runEntityStats.map((entry) => <FlexRow component="li" key={entry.entityId} gap={SPACING.md} align="center" className="nt-web-game-script-pane-53fa52-sx-7">
          <Caption className="nt-web-game-script-pane-53fa52-sx-8">{entry.entityId}</Caption>
          <Caption color="text.secondary" className="nt-web-game-script-pane-53fa52-sx-3">{t("i18n-next26.game.scriptTimeEntry", { duration: entry.durationMs.toFixed(1) })} {t("i18n-next26.game.scriptCallCount", { count: entry.calls })}</Caption>
        </FlexRow>)}
      </FlexColumn>}
      <FlexRow align="center" gap={SPACING.md} className="nt-web-game-script-pane-53fa52-sx-9">
        <Caption color="text.secondary" className="nt-web-game-script-pane-53fa52-sx-10">{limits}</Caption>
        {runSummary && <Caption role="status" className="nt-web-game-script-pane-53fa52-sx-11">{runSummary}</Caption>}
      </FlexRow>
    </FlexColumn>
  );
}
