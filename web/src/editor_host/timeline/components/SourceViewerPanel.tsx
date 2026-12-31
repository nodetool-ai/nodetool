/**
 * SourceViewerPanel — the source monitor: the asset selected in the explorer,
 * an in and out point on it, and Append / Insert / Overwrite into the
 * sequence at the playhead. Three-point editing, the Premiere source monitor
 * and the Final Cut browser range in one panel.
 */
import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PlaylistAddOutlinedIcon, KeyboardTabOutlinedIcon, FlipToFrontOutlinedIcon } from "@nodetool-ai/ui/icons";

import { useLibrarySelectedAsset } from "../../../stores/AssetGridStore";
import { usePanelStore } from "../../../stores/PanelStore";
import { useTimelineStoreApi } from "../TimelineStore";
import { useTimelineUIStore, useTimelineUIStoreApi } from "../TimelineUIStore";
import { useTimelinePlaybackStoreApi } from "../TimelinePlaybackStore";
import { AudioPlayback, Caption, EditorButton, FlexColumn, FlexRow, ResponsiveImage, ShortcutHint, SPACING, Text, Tooltip, TruncatedText, VideoPlayer } from "../../../components/ui_primitives";
import { InspectorPillInput, InspectorRow, parseSeconds } from "@nodetool-ai/timeline-editor/inspector";
import {
  assetMediaType,
  performSourceEdit,
  sourceRangeFor,
  type SourceEditKind,
  TIMELINE_KEYMAPS,
  bindingKeys
} from "@nodetool-ai/timeline-editor/tracks";
import { useSettingsStore } from "../../../stores/SettingsStore";
import "./SourceViewerPanel.css";

const formatSeconds = (ms: number): string => (ms / 1000).toFixed(2);

export const SourceViewerPanel: React.FC = memo(() => {
  const { t } = useTranslation();
  const isLibraryActive = usePanelStore(
    (s) => s.panel.activeView === "library" || s.panel.activeView === "assets"
  );
  const libraryAsset = useLibrarySelectedAsset();
  const asset = isLibraryActive ? libraryAsset : null;
  const assetId = asset?.id;
  const sourceRange = useTimelineUIStore((s) => s.sourceRange);
  const setSourceRange = useTimelineUIStore((s) => s.setSourceRange);
  const sourceCue = useTimelineUIStore((s) => s.sourceCue);
  const cueSeconds =
    sourceCue && sourceCue.assetId === assetId
      ? sourceCue.timeMs / 1000
      : undefined;
  const docApi = useTimelineStoreApi();
  const uiApi = useTimelineUIStoreApi();
  const playbackApi = useTimelinePlaybackStoreApi();
  const preset = useSettingsStore((s) => s.settings.timelineKeyboardPreset);

  // The player's own time, so "mark in/out here" reads where it is parked.
  const playerTimeRef = useRef(0);
  const [sourceDurationMs, setSourceDurationMs] = useState<number | null>(null);
  const onDurationChange = useCallback(
    (seconds: number) => {
      const durationMs = Math.round(seconds * 1000);
      setSourceDurationMs(durationMs);
      if (durationMs > 0 && assetId && sourceRange?.assetId !== assetId) {
        setSourceRange({ assetId, inMs: 0, outMs: durationMs });
      }
    },
    [assetId, setSourceRange, sourceRange]
  );
  const onTimeUpdate = useCallback((sec: number) => {
    playerTimeRef.current = Math.round(sec * 1000);
  }, []);

  // A new asset starts with no range. Marks on the same asset survive a
  // remount, such as switching explorer tabs and back.
  useEffect(() => {
    if (assetId && uiApi.getState().sourceRange?.assetId !== assetId) {
      setSourceRange(null);
    }
    setSourceDurationMs(null);
    playerTimeRef.current = 0;
  }, [assetId, setSourceRange, uiApi]);

  const run = useCallback(
    (kind: SourceEditKind) => {
      const id = performSourceEdit(kind, {
        doc: docApi.getState(),
        ui: uiApi.getState(),
        playheadMs: playbackApi.getState().currentTimeMs,
        asset: asset ?? undefined
      });
      if (id) uiApi.getState().selectClip(id);
    },
    [asset, docApi, uiApi, playbackApi]
  );

  if (!asset) {
    return (
      <div className="nt-web-source-viewer-panel-e638a0-panel-styles">
        <Text size="small">
          {t("timeline.source.selectAsset")}
        </Text>
      </div>
    );
  }

  const mediaType = assetMediaType(asset.content_type);
  const range = sourceRangeFor(asset, sourceRange);
  const locator = `asset://${asset.id}`;
  const keys = (action: "sourceAppend" | "sourceInsert" | "sourceOverwrite") =>
    bindingKeys(TIMELINE_KEYMAPS[preset][action][0]);

  const markSource = (edge: "in" | "out") => {
    const currentRange = sourceRangeFor(asset, uiApi.getState().sourceRange);
    const timeMs = Math.max(
      0, Math.min(playerTimeRef.current, sourceDurationMs ?? Infinity)
    );
    setSourceRange(
      edge === "in"
        ? { assetId: asset.id, inMs: timeMs, outMs: Math.max(timeMs, currentRange.outMs) }
        : { assetId: asset.id, inMs: Math.min(timeMs, currentRange.inMs), outMs: timeMs }
    );
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement ||
      (event.target instanceof HTMLElement && event.target.isContentEditable)
    ) return;
    if (mediaType === "video" && (event.key === "i" || event.key === "o")) {
      event.preventDefault();
      event.stopPropagation();
      markSource(event.key === "i" ? "in" : "out");
    }
  };

  return (
    <div
      className="nt-web-source-viewer-panel-e638a0-panel-styles"
      data-testid="source-viewer"
      role="region"
      aria-label={t("timeline.source.monitor")}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <FlexColumn gap={SPACING.md}>
        <TruncatedText variant="body2" className="nt-web-source-viewer-panel-e638a0-sx-1" showTooltip>
          {asset.name}
        </TruncatedText>
        <div className="nt-web-source-viewer-panel-e638a0-media-box-styles">
          {mediaType === "video" && (
            <VideoPlayer
              locator={locator}
              label={asset.name}
              onTimeUpdate={onTimeUpdate}
              onDurationChange={onDurationChange}
              seekToSeconds={cueSeconds}
            />
          )}
          {mediaType === "audio" && <AudioPlayback locator={locator} label={asset.name} />}
          {mediaType === "image" && (
            <ResponsiveImage locator={locator} alt={asset.name} fit="contain" />
          )}
          {!mediaType && <Caption>{t("timeline.source.unsupportedAsset")}</Caption>}
        </div>

        <InspectorRow label={t("timeline.source.in") }>
          <FlexRow gap={SPACING.xs} align="center">
            <InspectorPillInput
              value={formatSeconds(range.inMs)}
              unit="s"
              ariaLabel={t("timeline.source.inPoint")}
              onCommit={(raw) => {
                const inMs = parseSeconds(raw);
                if (inMs !== null) {
                  const boundedInMs = Math.min(inMs, sourceDurationMs ?? Number.POSITIVE_INFINITY);
                  setSourceRange({ assetId: asset.id, inMs: Math.min(boundedInMs, range.outMs), outMs: range.outMs });
                }
              }}
            />
            {mediaType === "video" && (
              <Tooltip title={<ShortcutHint shortcut={["I"]} />}>
                <EditorButton size="small" variant="text" onClick={() => markSource("in")} aria-keyshortcuts="I">
                  {t("timeline.source.markIn")}
                </EditorButton>
              </Tooltip>
            )}
          </FlexRow>
        </InspectorRow>
        <InspectorRow label={t("timeline.source.out") }>
          <FlexRow gap={SPACING.xs} align="center">
            <InspectorPillInput
              value={formatSeconds(range.outMs)}
              unit="s"
              ariaLabel={t("timeline.source.outPoint")}
              onCommit={(raw) => {
                const outMs = parseSeconds(raw);
                if (outMs !== null) {
                  const boundedOutMs = Math.min(outMs, sourceDurationMs ?? Number.POSITIVE_INFINITY);
                  setSourceRange({ assetId: asset.id, inMs: range.inMs, outMs: Math.max(range.inMs, boundedOutMs) });
                }
              }}
            />
            {mediaType === "video" && (
              <Tooltip title={<ShortcutHint shortcut={["O"]} />}>
                <EditorButton size="small" variant="text" onClick={() => markSource("out")} aria-keyshortcuts="O">
                  {t("timeline.source.markOut")}
                </EditorButton>
              </Tooltip>
            )}
          </FlexRow>
        </InspectorRow>
        <Caption className="nt-web-source-viewer-panel-e638a0-sx-2">
          {t("timeline.source.rangeSummary", { duration: formatSeconds(range.outMs - range.inMs) })}
        </Caption>

        <FlexRow gap={SPACING.sm} wrap>
          <Tooltip title={<ShortcutHint shortcut={keys("sourceAppend")} />}>
            <EditorButton size="small" variant="outlined" startIcon={<PlaylistAddOutlinedIcon />} onClick={() => run("append")} disabled={!mediaType}>
              {t("timeline.source.append")}
            </EditorButton>
          </Tooltip>
          <Tooltip title={<ShortcutHint shortcut={keys("sourceInsert")} />}>
            <EditorButton size="small" variant="outlined" startIcon={<KeyboardTabOutlinedIcon />} onClick={() => run("insert")} disabled={!mediaType}>
              {t("timeline.source.insert")}
            </EditorButton>
          </Tooltip>
          <Tooltip title={<ShortcutHint shortcut={keys("sourceOverwrite")} />}>
            <EditorButton size="small" variant="outlined" startIcon={<FlipToFrontOutlinedIcon />} onClick={() => run("overwrite")} disabled={!mediaType}>
              {t("timeline.source.overwrite")}
            </EditorButton>
          </Tooltip>
        </FlexRow>
      </FlexColumn>
    </div>
  );
});
SourceViewerPanel.displayName = "SourceViewerPanel";

export default SourceViewerPanel;
