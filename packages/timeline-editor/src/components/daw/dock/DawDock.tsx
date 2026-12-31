/**
 * The DAW-mode bottom dock: Mixer, Devices, Piano roll and Harmony tabs over
 * the full width of the editor.
 *
 * The dock follows the editing: double-clicking a midi clip (anything that
 * opens the piano roll) switches to the Piano roll tab, a track header's
 * instrument button switches to Devices on that track, and selecting a clip
 * on an audio or midi track focuses that track's device chain.
 */

import React, { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ExtensionOutlinedIcon,
  PianoOutlinedIcon,
  QueueMusicOutlinedIcon,
  TuneOutlinedIcon
} from "@nodetool-ai/ui/icons";

import {
  useTimelineStore,
  useTimelineStoreApi,
  useTimelineUIStore,
  useTimelineUIStoreApi
} from "../../../stores/TimelineInstance.js";
import {
  useTimelineLayoutStore,
  type DawDockTab
} from "../../../stores/TimelineLayoutStore.js";
import {
  EditorButton,
  EmptyState,
  FlexColumn,
  TabGroup,
  type TabItem
} from "@nodetool-ai/ui";
import { PianoRollPanel } from "../../pianoRoll/PianoRollPanel.js";
import { MixerView } from "../mixer/MixerView.js";
import { HarmonyPanel } from "../harmony/HarmonyPanel.js";
import { DawPanelErrorBoundary } from "./DawPanelErrorBoundary.js";
import { DeviceChainView, isDeviceTrack, type DeviceTarget } from "./DeviceChainView.js";
import "../../../styles/dawWorkspace.css";

/**
 * The channel the Devices tab shows. Starts on the first audio or midi track
 * and follows the clip selection and the track headers' instrument button.
 */
function useDeviceTarget(): [DeviceTarget | null, (target: DeviceTarget) => void] {
  const uiApi = useTimelineUIStoreApi();
  const docApi = useTimelineStoreApi();
  const setTab = useTimelineLayoutStore((s) => s.setDawDockTab);
  const firstDeviceTrackId = useTimelineStore(
    (s) => s.tracks.find(isDeviceTrack)?.id ?? null
  );
  const [target, setTarget] = useState<DeviceTarget | null>(null);

  useEffect(
    () =>
      uiApi.subscribe((state, previous) => {
        if (
          state.expandedInstrumentTrackId !== previous.expandedInstrumentTrackId &&
          state.expandedInstrumentTrackId
        ) {
          setTarget({ kind: "track", trackId: state.expandedInstrumentTrackId });
          setTab("devices");
          return;
        }
        if (state.selectedClipIds === previous.selectedClipIds) return;
        const doc = docApi.getState();
        for (const clipId of state.selectedClipIds) {
          const clip = doc.clips.find((c) => c.id === clipId);
          const track = clip && doc.tracks.find((t) => t.id === clip.trackId);
          if (track && isDeviceTrack(track)) {
            setTarget({ kind: "track", trackId: track.id });
            return;
          }
        }
      }),
    [uiApi, docApi, setTab]
  );

  const resolved = target ?? (firstDeviceTrackId ? { kind: "track" as const, trackId: firstDeviceTrackId } : null);
  return [resolved, setTarget];
}

/** Piano roll tab: the clip the roll is open on, or a way to open one. */
const PianoRollTab: React.FC = memo(() => {
  const { t } = useTranslation();
  const clipId = useTimelineUIStore((s) => s.pianoRollClipId);
  const openPianoRoll = useTimelineUIStore((s) => s.openPianoRoll);
  const selectedIds = useTimelineUIStore((s) => s.selectedClipIds);
  const selectedMidiClipId = useTimelineStore(
    (s) => s.clips.find((c) => c.mediaType === "midi" && selectedIds.has(c.id))?.id ?? null
  );
  if (clipId) return <PianoRollPanel docked />;
  return (
    <FlexColumn align="center" justify="center" fullHeight fullWidth>
      <EmptyState
        title={t("batch2_26.daw.dock.noClipOpen")}
        description={t("batch2_26.daw.dock.noClipOpenDescription")}
      />
      {selectedMidiClipId && (
        <EditorButton variant="outlined" size="small" onClick={() => openPianoRoll(selectedMidiClipId)}>
          {t("batch2_26.daw.dock.editSelectedClip")}
        </EditorButton>
      )}
    </FlexColumn>
  );
});
PianoRollTab.displayName = "PianoRollTab";

export interface DawDockProps {
  heightPx: number;
  renderFallbackInstrument?: (trackId: string) => React.ReactNode;
}

export const DawDock: React.FC<DawDockProps> = memo(({ heightPx, renderFallbackInstrument }) => {
  const { t } = useTranslation();
  const tab = useTimelineLayoutStore((s) => s.dawDockTab);
  const setTab = useTimelineLayoutStore((s) => s.setDawDockTab);
  const uiApi = useTimelineUIStoreApi();
  const [deviceTarget, setDeviceTarget] = useDeviceTarget();

  // Opening the piano roll anywhere brings its tab forward.
  useEffect(
    () =>
      uiApi.subscribe((state, previous) => {
        if (state.pianoRollClipId && state.pianoRollClipId !== previous.pianoRollClipId) {
          setTab("pianoRoll");
        }
      }),
    [uiApi, setTab]
  );

  // D67: a plug-in editor opens in the docked Devices panel, never as a
  // popover over the strips.
  const openEffectInDock = useCallback(
    (trackId: string | null) => {
      setDeviceTarget(trackId ? { kind: "track", trackId } : { kind: "master" });
      setTab("devices");
    },
    [setDeviceTarget, setTab]
  );

  const handleTab = useCallback((value: string) => setTab(value as DawDockTab), [setTab]);
  const dockTabs: TabItem[] = [
    { value: "mixer", label: t("batch2_26.daw.dock.mixer"), icon: <TuneOutlinedIcon fontSize="small" /> },
    { value: "devices", label: t("batch2_26.daw.dock.devices"), icon: <ExtensionOutlinedIcon fontSize="small" /> },
    { value: "pianoRoll", label: t("batch2_26.daw.dock.pianoRoll"), icon: <PianoOutlinedIcon fontSize="small" /> },
    { value: "harmony", label: t("batch2_26.daw.dock.harmony"), icon: <QueueMusicOutlinedIcon fontSize="small" /> }
  ];

  return (
    <FlexColumn
      fullWidth
      className="nt-timeline-daw-dock"
      style={{ height: heightPx }}
      data-testid="daw-dock"
      role="region"
      aria-label={t("batch2_26.daw.dock.ariaLabel")}
    >
      <TabGroup
        tabs={dockTabs}
        value={tab}
        onChange={handleTab}
        size="small"
        className="nt-timeline-daw-dock-tabs"
      />
      <FlexColumn fullWidth className="nt-timeline-daw-dock-body">
        <DawPanelErrorBoundary panelName={dockTabs.find((item) => item.value === tab)?.label ?? t("batch2_26.daw.dock.dock")}>
          {tab === "mixer" ? (
            <MixerView onOpenEffect={openEffectInDock} />
          ) : tab === "devices" ? (
            <DeviceChainView
              target={deviceTarget}
              onTargetChange={setDeviceTarget}
              renderFallbackInstrument={renderFallbackInstrument}
            />
          ) : tab === "pianoRoll" ? (
            <PianoRollTab />
          ) : (
            <HarmonyPanel />
          )}
        </DawPanelErrorBoundary>
      </FlexColumn>
    </FlexColumn>
  );
});

DawDock.displayName = "DawDock";
