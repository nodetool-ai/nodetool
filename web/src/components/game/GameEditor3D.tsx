import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { gameEntity3D, type GameDocument3D } from "@nodetool-ai/protocol";
import { validateGame3D, type AnyGameDocumentOp } from "@nodetool-ai/game-runtime";
import { trpc, trpcClient } from "../../trpc/client";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { getGameDraftStore, useGameDraft } from "../../stores/game/GameDraftStore";
import { useGamePanelLayoutStore } from "../../stores/game/useGamePanelLayoutStore";
import { anyGameMergeAdapter } from "../../stores/game/anyMerge";
import { absorbServerGameDraft, captureGameDraftBatch, flushGameDraft, isRejectedGameSave, pullGameDraft } from "../../stores/game/draftSave";
import {
  getGameSaveFlight,
  hydrateGameDraftFromQuery,
  restoreGameDraftRevision,
  syncGameTabDraftState,
  useGameDraftUnmountFlush
} from "./gameDraftLifecycle";
import { mergeByUnits } from "../../stores/documentMerge";
import { useConflictStore } from "../../stores/ConflictStore";
import { registerDocumentSync } from "../../stores/documentSync";
import { useDocumentConflicts } from "../../hooks/useDocumentConflicts";
import { Caption, CollapsibleSection, ConflictBanner, Dialog, EditorButton, EmptyState, FlexColumn, FlexRow, Label, LoadingSpinner, SPACING, Text, TextInput, type DocumentBarRender } from "../ui_primitives";
import ErrorBanner from "../support/ErrorBanner";
import ReportBugButton from "../support/ReportBugButton";
import GameAgentPanel from "./panels/agent/GameAgentPanel";
import { publishGameDraft } from "./gamePublish";
import GameChanges from "./panels/changes/GameChanges";
import GameAuthoringPreview from "./panels/authoring/GameAuthoringPreview";
import GameHierarchy3D from "./panels/hierarchy/GameHierarchy3D";
import GameInspector3D from "./panels/inspector/GameInspector3D";
import GameScriptPane from "./panels/scripts/GameScriptPane";
import GameAssetBrowser from "./panels/assets/GameAssetBrowser";
import GameEditorShell, { withGameDocumentBar } from "./shell/GameEditorShell";
import GameRevisions from "./panels/revisions/GameRevisions";
import GameDraftRecovery, { isMissingDraft } from "./GameDraftRecovery";
import { useGameScriptDiagnostics } from "./panels/scripts/useGameScriptDiagnostics";
import type { GameDiagnosticSession } from "./panels/scripts/gameScriptDiagnostics";
import { openGameDiagnosticSession3D } from "./viewport3d/gameSessionAssets3D";
import { useGameAssistantDraft, useRevealAssistantForKickoff } from "./panels/agent/useGameAssistantDraft";
import GameConsolePanel from "./panels/console/GameConsolePanel";
import AnimationGraphPanel from "./panels/animation/AnimationGraphPanel";
import { gameValidationConsoleEntries } from "./panels/console/gameConsoleModel";
import { useGameConsoleFeed } from "./panels/console/useGameConsoleFeed";
import GameProfilerPanel from "./panels/profiler/GameProfilerPanel";
import { gamePlaytestPrompt, gameScriptErrorPrompt, gameSelectionPrompt } from "./gameAssistantPrompt";
import GameViewport3D, { type GameViewportAction3D } from "./viewport3d/GameViewport3D";
import { scriptFailure } from "./useGamePlaySession";
import { EMPTY_INPUT_3D, useGamePlaySession3D } from "./useGamePlaySession3D";
import "./GameEditor3D.css";

async function openDiagnosticSession(document: GameDocument3D, signal: AbortSignal): Promise<GameDiagnosticSession> {
  const session = await openGameDiagnosticSession3D(document, signal);
  return { step: () => session.step(EMPTY_INPUT_3D), dispose: () => session.dispose() };
}

interface GameEditor3DProps {
  readonly refId: string;
  readonly active: boolean;
  /** Draws the workspace document bar in place of the editor's title row. */
  readonly documentBar?: DocumentBarRender;
}
interface GameEditor3DContentProps extends GameEditor3DProps {
  readonly document: GameDocument3D;
  readonly name: string;
  readonly projectId: string;
  readonly loadedTokenRef: MutableRefObject<string | null>;
}

function GameEditor3DContent({ refId, active, document, name, projectId, documentBar, loadedTokenRef }: GameEditor3DContentProps) {
  const { t } = useTranslation();
  const selectedIds = useGameDraft(refId, (state) => state.selectedIds);
  const saveStatus = useGameDraft(refId, (state) => state.saveStatus);
  const draftError = useGameDraft(refId, (state) => state.error);
  const canUndo = useStore(getGameDraftStore(refId), (state) => state.canUndo);
  const canRedo = useStore(getGameDraftStore(refId), (state) => state.canRedo);
  const [sceneId, setSceneId] = useState(document.entrySceneId);
  const layoutStore = useGamePanelLayoutStore();
  const assistant = useGameAssistantDraft(layoutStore);
  useRevealAssistantForKickoff(refId, layoutStore);
  const assistantOpen = useStore(layoutStore, (state) => !state.layout.hidden.includes("assistant"));
  const inspectorOpen = useStore(layoutStore, (state) => !state.layout.hidden.includes("inspector"));
  const treeOpen = useStore(layoutStore, (state) => !state.layout.hidden.includes("hierarchy") || !state.layout.hidden.includes("revisions"));
  const publishFlight = useRef<Promise<void> | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishMessage, setPublishMessage] = useState("");
  const [scriptKey, setScriptKey] = useState<{ sceneId: string; entityId: string; index: number } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [assetId, setAssetId] = useState("");
  const [assetSlot, setAssetSlot] = useState("model");
  const [highlightedIds, setHighlightedIds] = useState<string[]>([]);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [focusMessage, setFocusMessage] = useState<{ threadId: string; messageId: string; requestId: number } | null>(null);
  const activeSceneId = document.scenes.some((scene) => scene.id === sceneId) ? sceneId : document.entrySceneId;
  const scene = document.scenes.find((entry) => entry.id === activeSceneId);
  const selected = scene?.entities.find((entity) => entity.id === selectedIds[0]);
  const host = useGamePlaySession3D({ refId, document, active, editorSceneId: activeSceneId });
  const diagnostics = useGameScriptDiagnostics(document, openDiagnosticSession);
  const hostScriptError = host.error?.includes("Game script") ? scriptFailure(host.error, (host.inspection?.tick ?? 0) + 1) : null;
  const scriptError = diagnostics.error ?? hostScriptError;
  useGameConsoleFeed(refId, { runtimeError: host.error, scriptError: hostScriptError, diagnosticError: diagnostics.error, tick: host.inspection?.tick ?? 0,
    scriptLogs: host.scriptLogs });
  const diagnostics3D = useMemo(() => validateGame3D(document).diagnostics, [document]);
  const consoleValidation = useMemo(() => gameValidationConsoleEntries(diagnostics3D, document), [diagnostics3D, document]);
  const conflicts = useDocumentConflicts("game", refId);
  const queries = trpc.useUtils();
  const { data: revisions } = trpc.games.revisions.useQuery({ id: refId }, { staleTime: 15_000 });
  const { data: changeEntries } = trpc.games.draftChanges.useQuery({ id: refId });
  const savingRef = getGameSaveFlight(refId);
  const onOps = useCallback((ops: AnyGameDocumentOp[], label?: string): boolean => {
    return getGameDraftStore(refId).getState().apply(ops, label === undefined ? undefined : { label });
  }, [refId]);
  const onViewportOps = useCallback((ops: AnyGameDocumentOp[], gestureId?: number, action?: GameViewportAction3D): void => {
    const updates = ops.flatMap((op) => op.op === "update_entity" ? [op] : []);
    const entity = scene?.entities.find((candidate) => candidate.id === updates[0]?.entity_id);
    const set = updates[0]?.set;
    const transform = set && "transform3d" in set ? set.transform3d : undefined;
    const rotated = transform?.rotation?.some((value, index) => value !== entity?.transform3d.rotation[index]);
    const scaled = transform?.scale && (transform.scale.x !== entity?.transform3d.scale.x
      || transform.scale.y !== entity?.transform3d.scale.y || transform.scale.z !== entity?.transform3d.scale.z);
    const subject = updates.length > 1 ? t("i18n-next26.game.entityCount", { count: updates.length }) : entity?.name || entity?.id || t("i18n-next26.game.entity");
    const verb = action ?? (rotated ? "Rotate" : scaled ? "Scale" : "Move");
    getGameDraftStore(refId).getState().apply(ops, { label: verb === "Ground" ? `Align ${subject} to ground` : `${verb} ${subject}`,
      mergeKey: "transform-selection", gestureId });
  }, [refId, scene]);
  const beginGesture = (): number => getGameDraftStore(refId).getState().beginGesture();
  const endGesture = (id: number): void => getGameDraftStore(refId).getState().endGesture(id);
  const select = useCallback((id: string, additive = false): void => { getGameDraftStore(refId).getState().select(id, additive); }, [refId]);
  const selectMany = useCallback((ids: string[]): void => { getGameDraftStore(refId).getState().selectMany(ids); }, [refId]);

  const pullFromServer = useCallback(async (): Promise<void> => {
    const server = await trpcClient.games.getDraft.query({ id: refId });
    queries.games.getDraft.setData({ id: refId }, server);
    const store = getGameDraftStore(refId);
    const current = store.getState();
    if (server.game.draftUpdatedAt === current.baseUpdatedAt) {
      loadedTokenRef.current = server.game.draftUpdatedAt;
      return;
    }
    if (!current.document || !current.savedDocument || current.pendingOps.length === 0) {
      current.load(server.document, server.game.draftUpdatedAt);
      loadedTokenRef.current = server.game.draftUpdatedAt;
      syncGameTabDraftState(refId);
      return;
    }
    const merged = mergeByUnits(current.savedDocument, current.document, server.document, anyGameMergeAdapter(current.document), { mergeWithoutOps: true });
    current.applyMerged(merged.doc, server.document, server.game.draftUpdatedAt);
    loadedTokenRef.current = server.game.draftUpdatedAt;
    syncGameTabDraftState(refId);
    useConflictStore.getState().addConflicts(`game:${refId}`, merged.conflicts, {
      onAccept: (unitId) => {
        const conflict = merged.conflicts.find((entry) => entry.unit.id === unitId);
        if (conflict) { store.getState().acceptConflict(server.document, conflict.unit.kind, unitId); }
      }, onDiscard: () => undefined
    });
  }, [loadedTokenRef, queries.games.getDraft, refId]);

  const pull = useCallback(async (): Promise<void> => {
    await pullGameDraft(savingRef, pullFromServer);
    setOperationError(null);
  }, [pullFromServer, savingRef]);

  const flush = useCallback(async (): Promise<void> => {
    const save = async (): Promise<void> => {
      const store = getGameDraftStore(refId);
      let retries = 0;
      while (store.getState().pendingOps.length > 0) {
        const state = store.getState();
        if (!state.baseUpdatedAt) { return; }
        const batch = captureGameDraftBatch(refId);
        if (!batch) { return; }
        state.setSaving(batch.count);
        syncGameTabDraftState(refId);
        try {
          const result = "document" in batch
            ? await trpcClient.games.saveDraftDocument.mutate({ id: refId, baseUpdatedAt: state.baseUpdatedAt, document: batch.document })
            : await trpcClient.games.saveDraft.mutate({ id: refId, baseUpdatedAt: state.baseUpdatedAt, ops: batch.ops });
          store.getState().acknowledge(result.document, result.game.draftUpdatedAt, batch.count);
          queries.games.getDraft.setData({ id: refId }, result);
          loadedTokenRef.current = result.game.draftUpdatedAt;
          syncGameTabDraftState(refId);
          retries = 0;
        } catch (cause) {
          if (isMissingDraft(cause)) {
            store.getState().failSave("Draft source unavailable. Export your local draft before restoring.");
            syncGameTabDraftState(refId);
            await queries.games.getDraft.invalidate({ id: refId });
            throw cause;
          }
          try {
            const server = await trpcClient.games.getDraft.query({ id: refId });
            queries.games.getDraft.setData({ id: refId }, server);
            if (server.game.draftUpdatedAt !== state.baseUpdatedAt) {
              await pullFromServer();
              if (++retries <= 3 && (useConflictStore.getState().byKey[`game:${refId}`]?.conflicts.length ?? 0) === 0) { continue; }
            }
          } catch (recoveryError) {
            store.getState().failSave(recoveryError instanceof Error ? recoveryError.message : String(recoveryError));
            syncGameTabDraftState(refId);
            throw recoveryError;
          }
          if ("ops" in batch && isRejectedGameSave(cause)) {
            store.getState().requireDocumentSave();
            continue;
          }
          const message = cause instanceof Error ? cause.message : String(cause);
          store.getState().failSave(message);
          syncGameTabDraftState(refId);
          throw cause;
        }
      }
    };
    await flushGameDraft(savingRef, save);
    setOperationError(null);
  }, [loadedTokenRef, refId, pullFromServer, queries.games.getDraft, savingRef]);

  useEffect(() => registerDocumentSync("game", refId, {
    localRevision: () => getGameDraftStore(refId).getState().baseUpdatedAt,
    isDirty: () => getGameDraftStore(refId).getState().pendingOps.length > 0,
    reload: () => { void pull().catch((cause: unknown) => setOperationError(cause instanceof Error ? cause.message : String(cause))); },
    merge: () => { void pull().catch((cause: unknown) => setOperationError(cause instanceof Error ? cause.message : String(cause))); }
  }), [refId, pull]);

  useEffect(() => {
    if (saveStatus !== "unsaved" || conflicts.items.length > 0) { return; }
    const timer = window.setTimeout(() => { void flush().catch((cause: unknown) => setOperationError(cause instanceof Error ? cause.message : String(cause))); }, 500);
    return () => window.clearTimeout(timer);
  }, [saveStatus, document, flush, conflicts.items.length]);

  useGameDraftUnmountFlush(refId, flush, conflicts.items.length);

  const add = (kind: "box" | "sphere" | "light"): void => {
    const id = crypto.randomUUID().replaceAll("-", "");
    const entity = gameEntity3D.parse({ id, name: kind, transform3d: {},
      ...(kind === "light" ? { light3d: { kind: "point", color: scene?.environment.ambient.color, intensity: 10, range: 10 } } :
        { primitive: { kind, dimensions: { x: 1, y: 1, z: 1 } }, body3d: { type: "static" },
          collider3d: kind === "box" ? { kind: "box", halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } : { kind: "sphere", radius: 0.5 } }) });
    onOps([{ op: "add_entity", scene_id: activeSceneId, entity }]);
    select(id);
  };
  const publish = async (): Promise<void> => {
    setPublishing(true);
    try {
      await publishGameDraft({ id: refId, document, flight: publishFlight, message: publishMessage.trim(),
        flush, getDraft: () => getGameDraftStore(refId).getState(),
        fetchRevision: async () => (await trpcClient.games.get.query({ id: refId })).game.revision,
        publish: (request) => trpcClient.games.publish.mutate(request) });
      await queries.games.getDraft.invalidate({ id: refId });
      await queries.games.draftChanges.invalidate({ id: refId });
      await queries.games.revisions.invalidate({ id: refId });
      setPublishOpen(false);
      setPublishMessage("");
      setOperationError(null);
    } catch (cause) { setOperationError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setPublishing(false); }
  };
  const installModel = async (): Promise<void> => {
    try {
      await flush();
      await flushGameDraft(savingRef, async () => {
        const state = getGameDraftStore(refId).getState();
        if (!state.baseUpdatedAt) { throw new Error(t("i18n-next26.game.draftNotReadyForModel")); }
        await trpcClient.games.installAsset.mutate({ id: refId, assetId, slot: assetSlot, baseUpdatedAt: state.baseUpdatedAt });
        await pullFromServer();
      });
      setOperationError(null);
    } catch (cause) { setOperationError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const activeScript = scriptKey && document.scenes.find((entry) => entry.id === scriptKey.sceneId)
    ?.entities.find((entity) => entity.id === scriptKey.entityId);
  const behavior = activeScript?.behaviors[scriptKey?.index ?? -1];
  const askAssistant = (): void => {
    if (!scriptError || !scriptKey) { return; }
    assistant.draft(gameScriptErrorPrompt(scriptKey, scriptError));
  };
  const selectedEntities = scene?.entities.filter((entity) => selectedIds.includes(entity.id)) ?? [];
  const restoreRevision = async (revision: string): Promise<void> => {
    setRestoring(true);
    try {
      await restoreGameDraftRevision({
        gameId: refId,
        revision,
        savingFlight: savingRef,
        flushDraft: flush,
        loadedTokenRef,
        setDraftData: (result) => queries.games.getDraft.setData({ id: refId }, result),
        notReadyMessage: t("i18n-next26.game.draftNotReadyForRestore")
      });
      await queries.games.draftChanges.invalidate({ id: refId });
      setOperationError(null);
    } catch (cause) { setOperationError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setRestoring(false); }
  };
  // A generation runs for minutes while the user keeps editing and autosave keeps saving, so the
  // server binds onto whatever draft is current and the result is merged in, never loaded over.
  const serverAssetEdit = async (edit: () => Promise<unknown>): Promise<void> => {
    await edit();
    await pullGameDraft(savingRef, async () => {
      const server = await trpcClient.games.getDraft.query({ id: refId });
      queries.games.getDraft.setData({ id: refId }, server);
      absorbServerGameDraft(refId, server);
      loadedTokenRef.current = getGameDraftStore(refId).getState().baseUpdatedAt;
      syncGameTabDraftState(refId);
    });
    await queries.games.draftChanges.invalidate({ id: refId });
  };
  const restart = useMemo(() => host.playDocument && JSON.stringify({ ...host.playDocument, revision: document.revision }) !== JSON.stringify(document),
    [host.playDocument, document]);
  const notice = host.error || draftError || operationError || restart;
  return <GameEditorShell layoutStore={layoutStore} dimension="3d" active={active} documentBar={documentBar}
    exportGame={{ id: refId, name: name }}
    toolbar={{ name: name,
        playing: host.playing,
        playSession: Boolean(host.playDocument),
        loading: host.backend === "Initializing",
        saving: publishing || saveStatus === "saving",
        saveStatus: saveStatus,
        assistantOpen: assistantOpen,
        sceneTreeOpen: treeOpen,
        inspectorOpen: inspectorOpen,
        playHref: `/game/${encodeURIComponent(refId)}`,
        canUndo: canUndo,
        canRedo: canRedo,
        onUndo: () => getGameDraftStore(refId).getState().undo(),
        onRedo: () => getGameDraftStore(refId).getState().redo(),
        onPlay: host.beginPlay,
        onRestart: host.restart,
        onStop: host.stop,
        onStep: () => host.step(),
        onSave: host.save,
        onLoad: () => void host.load(),
        onPublish: () => setPublishOpen(true),
        onAssistant: () => layoutStore.getState().togglePanels(["assistant"]),
        onSceneTree: () => layoutStore.getState().togglePanels(["hierarchy", "revisions"]),
        onInspector: () => layoutStore.getState().togglePanels(["inspector"]) }}
    status={{ tick: host.inspection?.tick ?? 0,
        score: host.inspection?.score ?? 0,
        won: host.inspection?.won ?? false,
        backend: host.backend,
        hint: selected ? t("i18n-next26.game.selected", { name: selected.name || selected.id }) : t("i18n-next26.game.entitiesInScene", { count: scene?.entities.length ?? 0, scene: scene?.name ?? t("i18n-next26.game.scene") }) }}
    notices={<>
    {notice && <FlexColumn gap={SPACING.xs} className="nt-web-game-editor3-d-32d781-sx-1">
      {(host.error || draftError || operationError) && <ErrorBanner
        onRetry={host.error ? () => void host.replayBeforeError() : undefined} retryLabel={t("i18n-next26.game.replayBeforeError")}
        report={{ source: "panel-crash", summary: t("i18n-next26.game.editorFailed"), errorText: host.error ?? draftError ?? operationError ?? "",
          nodeDetail: `Game: ${refId}\nScene: ${activeSceneId}\nEntity: ${selected?.id ?? "none"}\nTick: ${host.inspection?.tick ?? 0}` }}>
        {host.error ?? draftError ?? operationError}
      </ErrorBanner>}
      {restart && <Caption role="status">{t("i18n-next26.game.draftChangedRestart")}</Caption>}
    </FlexColumn>}
    <GameAuthoringPreview key={refId} gameId={refId} document={document} flush={flush} onHighlight={setHighlightedIds} />
    {conflicts.items.length > 0 && <ConflictBanner conflicts={conflicts.items} onAccept={conflicts.accept} onDiscard={conflicts.discard} />}
    <GameChanges gameId={refId} document={document} onOps={onOps} onHover={setHighlightedIds}
      onFocusMessage={(threadId, messageId) => { layoutStore.getState().dispatch({ type: "reveal", panelId: "assistant" }); setFocusMessage({ threadId, messageId, requestId: Date.now() }); }} />
    </>}
    panels={[
      { id: "hierarchy", keyboardScope: true,
        node: <>
<GameHierarchy3D document={document} scene={scene} selectedIds={selectedIds} onSelect={select} onAdd={add}
          onSelectScene={(value) => { setSceneId(value); getGameDraftStore(refId).getState().selectMany([]); }}
          footer={<CollapsibleSection title={<Label component="span" className="nt-web-game-editor3-d-32d781-sx-2">{t("i18n-next26.game.modelAssets")}</Label>} compact defaultOpen={false}>
            <FlexColumn gap={SPACING.sm} className="nt-web-game-editor3-d-32d781-sx-3">
              <TextInput label={t("i18n-next26.game.ownedModelAssetId")} compact value={assetId} onChange={(event) => setAssetId(event.target.value)} />
              <TextInput label={t("i18n-next26.game.modelSlot")} compact value={assetSlot} onChange={(event) => setAssetSlot(event.target.value)} />
              <EditorButton variant="outlined" disabled={!assetId || !assetSlot} onClick={() => void installModel()}>{t("i18n-next26.game.prepareInstallModel")}</EditorButton>
              {Object.entries(document.assets).map(([slot, binding]) => <FlexRow key={slot} gap={SPACING.xs} align="center">
                <Caption className="nt-web-game-editor3-d-32d781-sx-4">{slot} · {binding.mediaKind}</Caption>
                {binding.mediaKind === "model" && <EditorButton onClick={() => useWorkspaceTabsStore.getState().openTab({
                  type: "model3d", ref: binding.sourceAssetId ?? binding.assetId, mode: "edit", title: slot, projectId
                })}>{t("i18n-next26.game.editModel")}</EditorButton>}
              </FlexRow>)}
              <Caption>{t("i18n-next26.game.reinstallModelAfterSaving")}</Caption>
            </FlexColumn>
          </CollapsibleSection>} />        </> },
      { id: "revisions",
        node: <GameRevisions revisions={revisions ?? []} busy={restoring || saveStatus === "saving"} onRestore={restoreRevision} /> },
      { id: "viewport", keyboardScope: true, node: <>
        <GameViewport3D document={document} host={host} selectedIds={selectedIds} highlightedIds={highlightedIds} sceneId={activeSceneId} onSelect={select} onSelectMany={selectMany} onOps={onViewportOps} onGestureStart={beginGesture} onGestureEnd={endGesture} />
      </> },
      { id: "scripts", visible: Boolean(scriptKey && activeScript && behavior?.kind === "script"),
        node: scriptKey && activeScript && behavior?.kind === "script" ? <GameScriptPane
          key={`${scriptKey.sceneId}:${scriptKey.entityId}:${scriptKey.index}`} dimension="3d" entityId={activeScript.id}
          entityName={activeScript.name} behaviorIndex={scriptKey.index} behavior={behavior}
          error={scriptError && (!scriptError.entityId || scriptError.entityId === activeScript.id) ? scriptError : null}
          onReplay={host.playDocument && !diagnostics.error && hostScriptError ? () => void host.replayBeforeError(hostScriptError) : undefined}
          onAskAssistant={askAssistant} onRunTenSeconds={() => void diagnostics.run()}
          runningTenSeconds={diagnostics.running} runSummary={diagnostics.summary} runEntityStats={diagnostics.byEntity}
          onChange={(source) => onOps([{ op: "set_script", scene_id: scriptKey.sceneId, entity_id: activeScript.id, index: scriptKey.index, source }])}
          onClose={() => { setScriptKey(null); layoutStore.getState().dispatch({ type: "hide", panelId: "scripts" }); }} /> : null },
      { id: "assets",
        node: <GameAssetBrowser gameId={refId} document={document} runServerEdit={serverAssetEdit} onOps={onOps}
          onSelectEntity={(entitySceneId, entityId) => { setSceneId(entitySceneId); select(entityId); }} onAskAssistant={assistant.draft} /> },
      { id: "console",
        node: <GameConsolePanel gameId={refId} document={document} liveEntries={consoleValidation}
          onSelectEntity={(entitySceneId, entityId) => { setSceneId(entitySceneId); select(entityId); }} onAskAssistant={assistant.draft} /> },
      { id: "profiler",
        node: <GameProfilerPanel profiler={host.profiler} document={document}
          source={{ gameId: refId, name, dimension: "3d", tickRate: document.tickRate }} /> },
      { id: "animation-graph", keyboardScope: true,
        node: <AnimationGraphPanel document={document} diagnostics={diagnostics3D} sceneId={activeSceneId} selectedEntityId={selected?.id}
          inspection={host.playDocument ? host.inspection : null} onOps={onOps} /> },
      { id: "inspector",
        node: <>
        <FlexColumn className="nt-web-game-editor3-d-32d781-sx-5">
          <GameInspector3D document={document} sceneId={activeSceneId} entityId={selected?.id} onOps={onOps} onOperationError={(message) => getGameDraftStore(refId).getState().reportOperationError(message)} onScript={(index) => { if (selected) { setScriptKey({ sceneId: activeSceneId, entityId: selected.id, index }); layoutStore.getState().dispatch({ type: "reveal", panelId: "scripts" }); } }} />
          {host.playDocument && !host.playing && <CollapsibleSection title={t("i18n-next26.game.runtimeState")} compact className="nt-web-game-editor3-d-32d781-sx-6"><Caption>{JSON.stringify(host.inspection?.entities.find((entity) => entity.id === selected?.id))}</Caption></CollapsibleSection>}
        </FlexColumn>
      </> },
      { id: "assistant",
        node: <>
        <GameAgentPanel gameId={refId} name={name} selectedEntityIds={selectedIds} behaviorIndex={scriptKey?.index} onThreadId={assistant.onThreadId} focusMessage={focusMessage} />
      </> }
    ]}
    commands={{
      "edit.undo": { run: () => getGameDraftStore(refId).getState().undo(), enabled: canUndo },
      "edit.redo": { run: () => getGameDraftStore(refId).getState().redo(), enabled: canRedo },
      "assistant.playtest": { run: () => assistant.draft(gamePlaytestPrompt()) },
      "assistant.explainSelection": { run: () => assistant.draft(gameSelectionPrompt(selectedEntities)), enabled: selectedEntities.length > 0 },
      "assistant.fixScriptError": { run: askAssistant, enabled: Boolean(scriptError && scriptKey) }
    }}
    dialogs={<>
    <Dialog open={publishOpen} onClose={() => setPublishOpen(false)} title={t("i18n-next26.game.publishTitle")}
      onConfirm={() => void publish()} confirmText={t("i18n-next26.game.publish")} isLoading={publishing} showActions>
      <FlexColumn gap={SPACING.sm}><Text>{t("i18n-next26.game.publishDescription")}</Text>
        <TextInput label={t("i18n-next26.game.revisionMessage")} value={publishMessage} onChange={(event) => setPublishMessage(event.target.value)} />
        <Text>{t("i18n-next26.game.changesSinceRevision")}</Text>
        {changeEntries?.length ? changeEntries.map((entry) => <Caption key={entry.id}>{entry.summary}</Caption>) : <Caption>{t("i18n-next26.game.noSavedChanges")}</Caption>}
      </FlexColumn>
    </Dialog>
    </>}
  />;

}

export default function GameEditor3D({ refId, active, documentBar }: GameEditor3DProps) {
  const { t } = useTranslation();
  const { data, isPending, error } = trpc.games.getDraft.useQuery({ id: refId }, { staleTime: 15_000 });
  const document = useGameDraft(refId, (state) => state.document?.schemaVersion === 3 ? state.document : null);
  const loadedTokenRef = useRef<string | null>(null);
  useEffect(() => {
    if (!data || data.document.schemaVersion !== 3) { return; }
    hydrateGameDraftFromQuery(refId, data, loadedTokenRef);
  }, [data, refId]);
  if (error?.data?.code === "PRECONDITION_FAILED") { return withGameDocumentBar(documentBar, <GameDraftRecovery key={refId} refId={refId} />); }
  if (isPending || (data && !document)) { return withGameDocumentBar(documentBar, <LoadingSpinner text={t("i18n-next26.game.loading3dGame")} />); }
  if (error || !data || !document) {
    const message = error?.message ?? t("i18n-next26.game.sourceUnavailable");
    return withGameDocumentBar(documentBar, <FlexColumn gap={SPACING.sm} align="center">
      <EmptyState variant="error" title={t("i18n-next26.game.couldNotLoad")} description={message} />
      <ReportBugButton context={{ source: "panel-crash", summary: t("i18n-next26.game.couldNotLoad"), errorText: message, nodeDetail: `Game: ${refId}` }} />
    </FlexColumn>);
  }
  return <GameEditor3DContent refId={refId} active={active} document={document} name={data.game.name} projectId={data.game.projectId}
    documentBar={documentBar} loadedTokenRef={loadedTokenRef} />;
}
