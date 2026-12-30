/**
 * The device view of a VST instrument track: which plug-in it loads, and a
 * button that opens the plug-in's own window. The window belongs to the
 * desktop app's VST host; each sound change made there comes back as plug-in
 * state and is written to the track, so the timeline document keeps it and the
 * next render plays it. The browser build has no host and says so.
 */

import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import type { VstMidiInstrument } from "@nodetool-ai/timeline";
import { vstEditorInstanceKey } from "@nodetool-ai/timeline/ops";

import {
  useTimelineInstance,
  useTimelineStore,
  useTimelineStoreApi
} from "../../../stores/TimelineInstance.js";
import {
  AlertBanner,
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  SelectField,
  SPACING
} from "@nodetool-ai/ui";
import type { InstrumentDeviceViewProps } from "./deviceViews.js";
import {
  type VstBridge,
  type VstHostStatus,
  type VstPluginInfo
} from "./vstBridge.js";

interface BridgeSnapshot {
  readonly statusPending: boolean;
  readonly statusData: VstHostStatus | undefined;
  readonly pluginsPending: boolean;
  readonly pluginsSuccess: boolean;
  readonly pluginsData: VstPluginInfo[] | undefined;
  readonly pluginsError: unknown;
}

interface BridgeScope {
  readonly id: string;
  readonly viewsOpen: Map<string, number>;
  readonly listeners: Set<() => void>;
  statusStarted: boolean;
  pluginsStarted: boolean;
  snapshot: BridgeSnapshot;
}

// Both the plug-in catalog and the track window belong to the desktop bridge.
const bridgeScopes = new WeakMap<VstBridge, BridgeScope>();

function scopeFor(bridge: VstBridge): BridgeScope {
  let scope = bridgeScopes.get(bridge);
  if (!scope) {
    scope = {
      id: createEditingInstance(),
      viewsOpen: new Map(),
      listeners: new Set(),
      statusStarted: false,
      pluginsStarted: false,
      snapshot: {
        statusPending: true,
        statusData: undefined,
        pluginsPending: false,
        pluginsSuccess: false,
        pluginsData: undefined,
        pluginsError: undefined
      }
    };
    bridgeScopes.set(bridge, scope);
  }
  return scope;
}

function updateScope(scope: BridgeScope, patch: Partial<BridgeSnapshot>): void {
  scope.snapshot = { ...scope.snapshot, ...patch };
  for (const listener of scope.listeners) listener();
}

function ensureStatusLoaded(bridge: VstBridge, scope: BridgeScope): void {
  if (scope.statusStarted) return;
  scope.statusStarted = true;
  void bridge.status().then(
    (statusData) => {
      updateScope(scope, { statusPending: false, statusData });
      if (statusData.available) {
        ensurePluginsLoaded(bridge, scope);
      }
    },
    (cause) => {
      updateScope(scope, {
        statusPending: false,
        statusData: { available: false, reason: cause instanceof Error ? cause.message : String(cause) }
      });
    }
  );
}

function ensurePluginsLoaded(bridge: VstBridge, scope: BridgeScope): void {
  if (scope.pluginsStarted) return;
  scope.pluginsStarted = true;
  updateScope(scope, { pluginsPending: true, pluginsError: undefined });
  void bridge.scan(false).then(
    (pluginsData) => {
      updateScope(scope, {
        pluginsPending: false,
        pluginsSuccess: true,
        pluginsData,
        pluginsError: undefined
      });
    },
    (pluginsError) => {
      updateScope(scope, {
        pluginsPending: false,
        pluginsSuccess: false,
        pluginsError
      });
    }
  );
}

function pluginLabel(plugin: Pick<VstPluginInfo, "name" | "vendor">): string {
  return plugin.vendor ? `${plugin.name} · ${plugin.vendor}` : plugin.name;
}

export function VstInstrument({ trackId, bridge }: {
  trackId: string;
  bridge: VstBridge;
}): React.JSX.Element {
  const scope = scopeFor(bridge);
  return (
    <VstHostedView
      key={scope.id + ":" + trackId}
      trackId={trackId}
      bridge={bridge}
      scope={scope}
    />
  );
}

export default VstInstrument;

function VstHostedView({
  trackId,
  bridge,
  scope
}: InstrumentDeviceViewProps & { bridge: VstBridge; scope: BridgeScope }): React.JSX.Element {
  const { t } = useTranslation();
  const doc = useTimelineStoreApi();
  const { consumeVstHostAppliedState, isVstHostMutationInFlight } = useTimelineInstance().services;
  const track = useTimelineStore((s) => s.tracks.find((x) => x.id === trackId));
  const instrument: VstMidiInstrument | null =
    track?.instrument?.type === "vst" ? track.instrument : null;
  const readOnly = !track || track.locked === true;
  const instance = vstEditorInstanceKey(trackId);
  const [editorOpen, setEditorOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const openPluginKeyRef = useRef<string | null>(null);
  const syncedStateRef = useRef<string | null>(null);
  const resyncRef = useRef({ pending: 0, version: 0 });

  const state = useSyncExternalStore(
    (onStoreChange) => {
      scope.listeners.add(onStoreChange);
      return () => {
        scope.listeners.delete(onStoreChange);
      };
    },
    () => scope.snapshot,
    () => scope.snapshot
  );

  useEffect(() => {
    ensureStatusLoaded(bridge, scope);
  }, [bridge, scope]);

  const available = state.statusData?.available === true;

  // The plug-in window reports each sound change; the track stores it.
  useEffect(() => {
    const writeState = (nextState: string | undefined) => {
      if (nextState === undefined || nextState.length === 0) return;
      const current = doc.getState().tracks.find((x) => x.id === trackId);
      if (current?.instrument?.type !== "vst" || current.instrument.state === nextState) return;
      syncedStateRef.current = nextState;
      doc.getState().setTrackInstrument(trackId, { ...current.instrument, state: nextState });
    };
    return bridge.onEvent((event) => {
      if (event.event === "exited") {
        resyncRef.current.version++;
        openPluginKeyRef.current = null;
        syncedStateRef.current = null;
        setEditorOpen(false);
        return;
      }
      if (event.instance !== instance) return;
      if (resyncRef.current.pending > 0) return;
      if (event.event === "state" && isVstHostMutationInFlight?.(instance, bridge)) return;
      writeState(event.state);
      if (event.event === "editorClosed") {
        openPluginKeyRef.current = null;
        syncedStateRef.current = null;
        setEditorOpen(false);
      }
    });
  }, [bridge, doc, instance, trackId, isVstHostMutationInFlight]);

  const chosen = instrument?.plugin ?? null;
  const chosenKey = chosen ? `${chosen.path}\n${chosen.uid}` : "";
  const instrumentState = instrument?.state ?? null;
  const trackName = track?.name ?? "";

  // Keep an open editor window in sync with undo/redo and external plugin swaps.
  useEffect(() => {
    if (!editorOpen) return;
    const resync = resyncRef.current;
    if (!chosen || chosenKey !== openPluginKeyRef.current) {
      openPluginKeyRef.current = null;
      syncedStateRef.current = null;
      resync.version++;
      setEditorOpen(false);
      void bridge.closeEditor(instance).catch(() => {});
      return;
    }
    if (instrumentState === syncedStateRef.current) return;
    if (consumeVstHostAppliedState?.(instance, instrumentState, bridge)) {
      syncedStateRef.current = instrumentState;
      return;
    }
    const seq = ++resync.version;
    const targetPlugin = chosen;
    const targetKey = chosenKey;
    const targetState = instrumentState;
    syncedStateRef.current = targetState;
    resync.pending++;
    void (async () => {
      try {
        await bridge.closeEditor(instance);
        if (seq !== resync.version) return;
        await bridge.openEditor({
          instance,
          plugin: { path: targetPlugin.path, uid: targetPlugin.uid },
          state: targetState,
          title: `${targetPlugin.name} · ${trackName}`
        });
        if (seq === resync.version) {
          openPluginKeyRef.current = targetKey;
          syncedStateRef.current = targetState;
        }
      } catch (cause) {
        if (seq === resync.version) {
          openPluginKeyRef.current = null;
          syncedStateRef.current = null;
          setEditorOpen(false);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        resync.pending--;
      }
    })();
  }, [
    bridge,
    chosen,
    chosenKey,
    editorOpen,
    instance,
    instrumentState,
    trackName,
    consumeVstHostAppliedState
  ]);

  // The window closes when the last view of this track goes away.
  useEffect(() => {
    const { viewsOpen } = scope;
    const resync = resyncRef.current;
    viewsOpen.set(instance, (viewsOpen.get(instance) ?? 0) + 1);
    return () => {
      // An undo waiting for closeEditor must not reopen an abandoned window.
      resync.version++;
      const left = (viewsOpen.get(instance) ?? 1) - 1;
      if (left > 0) {
        viewsOpen.set(instance, left);
        return;
      }
      viewsOpen.delete(instance);
      void bridge.closeEditor(instance).catch(() => {});
    };
  }, [bridge, instance, scope]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const choose = (key: string) => {
    const plugin = state.pluginsData?.find((p) => `${p.path}\n${p.uid}` === key);
    if (!plugin || !instrument) return;
    void run(async () => {
      if (editorOpen) {
        openPluginKeyRef.current = null;
        syncedStateRef.current = null;
        await bridge.closeEditor(instance);
        setEditorOpen(false);
      }
      doc.getState().setTrackInstrument(trackId, {
        ...instrument,
        plugin: { uid: plugin.uid, name: plugin.name, vendor: plugin.vendor, path: plugin.path },
        state: null
      });
    });
  };

  const rescan = () =>
    run(async () => {
      const pluginsData = await bridge.scan(true);
      updateScope(scope, {
        pluginsPending: false,
        pluginsSuccess: true,
        pluginsData,
        pluginsError: undefined
      });
    });

  const toggleEditor = () =>
    run(async () => {
      if (editorOpen) {
        openPluginKeyRef.current = null;
        syncedStateRef.current = null;
        await bridge.closeEditor(instance);
        setEditorOpen(false);
        return;
      }
      if (!instrument?.plugin) return;
      const targetKey = `${instrument.plugin.path}\n${instrument.plugin.uid}`;
      await bridge.openEditor({
        instance,
        plugin: { path: instrument.plugin.path, uid: instrument.plugin.uid },
        state: instrument.state,
        title: `${instrument.plugin.name} · ${track?.name ?? ""}`
      });
      openPluginKeyRef.current = targetKey;
      syncedStateRef.current = instrument.state;
      setEditorOpen(true);
    });

  if (state.statusPending) {
    return <Caption color="muted">{t("i18n-next59.vst.checking")}</Caption>;
  }
  if (!available) {
    return (
      <AlertBanner severity="warning" compact data-testid="vst-host-missing">
        {state.statusData?.reason ?? t("i18n-next59.vst.hostMissing")}
      </AlertBanner>
    );
  }

  const list = state.pluginsData ?? [];
  const options = list.map((p) => ({ value: `${p.path}\n${p.uid}`, label: pluginLabel(p) }));
  // A plug-in saved on another machine is shown even when this one lacks it.
  if (chosen && !list.some((p) => `${p.path}\n${p.uid}` === chosenKey)) {
    options.unshift({ value: chosenKey, label: t("i18n-next59.vst.missingPlugin", { name: pluginLabel(chosen) }) });
  }

  return (
    <FlexColumn gap={SPACING.sm} data-testid="vst-device">
      <SelectField
        label={t("i18n-next59.vst.plugin")}
        size="small"
        value={chosenKey}
        disabled={readOnly || busy || state.pluginsPending}
        options={[{ value: "", label: t("i18n-next59.vst.choose") }, ...options]}
        onChange={choose}
      />
      {state.pluginsPending && <Caption color="muted">{t("i18n-next59.vst.scanning")}</Caption>}
      {state.pluginsSuccess && list.length === 0 && (
        <Caption color="muted">{t("i18n-next59.vst.none")}</Caption>
      )}
      <FlexRow gap={SPACING.sm}>
        <EditorButton
          size="small"
          variant="outlined"
          disabled={readOnly || busy || !chosen}
          aria-pressed={editorOpen}
          onClick={() => void toggleEditor()}
        >
          {editorOpen ? t("i18n-next59.vst.closeWindow") : t("i18n-next59.vst.openWindow")}
        </EditorButton>
        <EditorButton size="small" variant="text" disabled={busy} onClick={() => void rescan()}>
          {t("i18n-next59.vst.rescan")}
        </EditorButton>
      </FlexRow>
      {Boolean(error || state.pluginsError) && (
        <Caption role="alert">{error || String(state.pluginsError)}</Caption>
      )}
      <Caption color="muted">{t("i18n-next59.vst.hint")}</Caption>
    </FlexColumn>
  );
}
