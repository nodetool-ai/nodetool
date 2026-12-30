/**
 * TimelineScriptPanel — the timeline's "Script" dock panel.
 *
 * With a linked script it lists the script's lines, compact and editable:
 * speaker, text, and a voice action on a line whose audio is missing or out of
 * date. Takes and waveforms stay in the script editor. Edits go to the script
 * store, and `useLinkedScriptSync` carries them into the timeline. Without a
 * linked script it shows the transcript editor and a way to link one.
 *
 * Uses `ui_primitives` only.
 */

import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { LinkIcon, LinkOffIcon, OpenInNewIcon, MicNoneIcon, AddOutlinedIcon as AddIcon, NoteAddOutlinedIcon } from "@nodetool-ai/ui/icons";

import { Panel, FlexColumn, FlexRow, Text, Caption, EditorButton, EditorMenu, MenuItemPrimitive, ToolbarIconButton, TextArea, LoadingSpinner, SPACING, TYPOGRAPHY } from "../../components/ui_primitives";

import { trpc } from "../../trpc/client";
import {
  effectiveVoice,
  lineStatus,
  type ScriptLine,
  type ScriptSpeaker
} from "@nodetool-ai/script-editor/store";
import { useWebEditorHost } from "../webEditorHost";
import {
  useTimelineStore,
  useTimelineStoreApi
} from "./TimelineStore";
import { useTimelineUIStore } from "./TimelineUIStore";
import {
  useTimelinePlaybackStoreApi,
  useTimelineUIStoreApi
} from "./TimelineInstance";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useTimelineCrossEditor } from "./timelineCrossEditorContext";
import { useTimeline } from "../../hooks/useTimelineSequence";
import { getErrorMessage } from "../../utils/errorHandling";
import { TranscriptPanel } from "./components/TranscriptPanel";
import "./TimelineScriptPanel.css";

export const TimelineScriptPanel: React.FC = memo(() => {
  const sequenceId = useTimelineStore((s) => s.sequenceId);
  const { useLinkedScriptId } = useTimelineCrossEditor();
  const scriptId = useLinkedScriptId(sequenceId);
  return scriptId ? (
    <LinkedScriptPanel scriptId={scriptId} />
  ) : (
    <TranscriptPanel headerAction={<LinkScriptButton />} />
  );
});
TimelineScriptPanel.displayName = "TimelineScriptPanel";

const LinkScriptButton: React.FC = memo(() => {
  const { t } = useTranslation();
  const sequenceId = useTimelineStore((s) => s.sequenceId);
  const { data: sequence } = useTimeline(sequenceId);
  const host = useWebEditorHost();
  const { useScriptTimelineLink } = useTimelineCrossEditor();
  const setScriptTimelineLink = useScriptTimelineLink();
  const utils = trpc.useUtils();
  const addNotification = useNotificationStore((s) => s.addNotification);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { data: scripts } = trpc.scripts.list.useQuery(
    { projectId: sequence?.projectId },
    { enabled: !!anchor && !!sequence, staleTime: 30_000 }
  );

  const link = useCallback(
    async (pick: { scriptId: string } | "new") => {
      setAnchor(null);
      if (!sequenceId || !sequence) return;
      try {
        let scriptId: string;
        if (pick === "new") {
          if (!host.scripts) {
            throw new Error("The host does not support creating scripts.");
          }
          const created = await host.scripts.create({
            name: t("i18n-next65.timeline.linkedScript.newScriptName", {
              name: sequence.name || t("i18n-next65.timeline.linkedScript.timeline")
            }),
            projectId: sequence.projectId
          });
          scriptId = created.id;
        } else {
          scriptId = pick.scriptId;
        }
        await setScriptTimelineLink(scriptId, sequenceId);
        await utils.scripts.list.invalidate();
      } catch (err) {
        addNotification({
          content: t("i18n-next65.timeline.linkedScript.linkFailed", {
            error: getErrorMessage(err)
          }),
          type: "error",
          alert: true
        });
      }
    },
    [sequenceId, sequence, utils, addNotification, t, host, setScriptTimelineLink]
  );

  return (
    <>
      <ToolbarIconButton
        icon={<LinkIcon fontSize="small" />}
        tooltip={t("i18n-next65.timeline.linkedScript.linkTooltip")}
        aria-label={t("i18n-next65.timeline.linkedScript.linkLabel")}
        disabled={!sequence}
        onClick={(event) => setAnchor(event.currentTarget)}
      />
      <EditorMenu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
      >
        <MenuItemPrimitive
          icon={<NoteAddOutlinedIcon fontSize="small" />}
          label={t("i18n-next65.timeline.linkedScript.newScript")}
          onClick={() => void link("new")}
        />
        {(scripts ?? []).map((script) => (
          <MenuItemPrimitive
            key={script.id}
            label={script.name}
            onClick={() => void link({ scriptId: script.id })}
          />
        ))}
      </EditorMenu>
    </>
  );
});
LinkScriptButton.displayName = "LinkScriptButton";

const LinkedScriptPanel: React.FC<{ scriptId: string }> = memo(
  ({ scriptId }) => {
    const { t } = useTranslation();
    const {
      useScriptStore,
      useScriptTimelineLink,
      scriptSpeed
    } = useTimelineCrossEditor();
    const script = useScriptStore((state) => state.scripts[scriptId]);
    const addLine = useScriptStore((state) => state.addLine);
    const setScriptTimelineLink = useScriptTimelineLink();
    const openTab = useWorkspaceTabsStore((s) => s.openTab);
    const utils = trpc.useUtils();
    const addNotification = useNotificationStore((s) => s.addNotification);

    const lineCount = useMemo(
      () => script?.sections.reduce((n, s) => n + s.lines.length, 0) ?? 0,
      [script]
    );

    const unlink = useCallback(async () => {
      try {
        await setScriptTimelineLink(scriptId, null);
        await utils.scripts.list.invalidate();
      } catch (err) {
        addNotification({
          content: t("i18n-next65.timeline.linkedScript.unlinkFailed", {
            error: getErrorMessage(err)
          }),
          type: "error",
          alert: true
        });
      }
    }, [scriptId, utils, addNotification, t, setScriptTimelineLink]);

    const openInEditor = useCallback(() => {
      openTab({
        type: "script",
        ref: scriptId,
        mode: "edit",
        title: script?.title || t("i18n-next65.timeline.linkedScript.untitled")
      });
    }, [openTab, scriptId, script?.title, t]);

    return (
      <Panel
        data-testid="timeline-script-panel"
        background="default"
        bordered={false}
        className="nt-web-timeline-script-panel-5af65d-sx-1"
      >
        <FlexColumn gap={SPACING.sm} className="nt-web-timeline-script-panel-5af65d-sx-2">
          <FlexRow align="center" justify="space-between" gap={SPACING.xs}>
            <FlexRow gap={SPACING.xs} align="baseline" className="nt-web-timeline-script-panel-5af65d-sx-3">
              <Text size="smaller" truncate>
                {script?.title || t("i18n-next65.timeline.linkedScript.untitled")}
              </Text>
              <Caption className="nt-web-timeline-script-panel-5af65d-sx-4">
                {t("i18n-next65.timeline.linkedScript.lines", { count: lineCount })}
              </Caption>
            </FlexRow>
            <FlexRow gap={SPACING.xs} align="center">
              <ToolbarIconButton
                icon={<OpenInNewIcon fontSize="small" />}
                tooltip={t("i18n-next65.timeline.linkedScript.openTooltip")}
                aria-label={t("i18n-next65.timeline.linkedScript.openLabel")}
                onClick={openInEditor}
              />
              <ToolbarIconButton
                icon={<LinkOffIcon fontSize="small" />}
                tooltip={t("i18n-next65.timeline.linkedScript.unlinkTooltip")}
                aria-label={t("i18n-next65.timeline.linkedScript.unlinkLabel")}
                onClick={() => void unlink()}
              />
            </FlexRow>
          </FlexRow>

          {!script ? (
            <FlexRow justify="center" className="nt-web-timeline-script-panel-5af65d-sx-5">
              <LoadingSpinner size="small" />
            </FlexRow>
          ) : (
            <FlexColumn
              gap={SPACING.none}
              className="nt-web-timeline-script-panel-5af65d-sx-6"
              data-testid="timeline-script-lines"
            >
              {script.sections.map((section) => (
                <FlexColumn key={section.id} gap={SPACING.none}>
                  {section.title ? (
                    <Caption
                      className="nt-web-timeline-script-panel-5af65d-sx-7"
                    >
                      {section.title}
                    </Caption>
                  ) : null}
                  {section.lines.map((line, index) => (
                    <ScriptLineItem
                      key={line.id}
                      scriptId={scriptId}
                      line={line}
                      cast={script.cast}
                      speed={scriptSpeed(script)}
                      showSpeaker={
                        index === 0 ||
                        section.lines[index - 1].speakerId !== line.speakerId
                      }
                    />
                  ))}
                </FlexColumn>
              ))}
              <FlexRow className="nt-web-timeline-script-panel-5af65d-sx-8">
                <EditorButton
                  size="small"
                  variant="text"
                  startIcon={<AddIcon />}
                  onClick={() => addLine(scriptId)}
                >
                  {t("i18n-next65.timeline.linkedScript.addLine")}
                </EditorButton>
              </FlexRow>
            </FlexColumn>
          )}
        </FlexColumn>
      </Panel>
    );
  }
);
LinkedScriptPanel.displayName = "LinkedScriptPanel";

interface ScriptLineItemProps {
  scriptId: string;
  line: ScriptLine;
  cast: ScriptSpeaker[];
  speed: number | null;
  /** The speaker name heads a run of lines by one speaker, as in a screenplay. */
  showSpeaker: boolean;
}

const ScriptLineItem: React.FC<ScriptLineItemProps> = memo(
  ({ scriptId, line, cast, speed, showSpeaker }) => {
    const { t } = useTranslation();
    const { useScriptStore, voiceLine } = useTimelineCrossEditor();
    const patchLine = useScriptStore((state) => state.patchLine);
    const removeLine = useScriptStore((state) => state.removeLine);
    const voicing = useScriptStore((state) => !!state.voicingLineIds[line.id]);
    const addNotification = useNotificationStore((s) => s.addNotification);
    const docApi = useTimelineStoreApi();
    const playbackApi = useTimelinePlaybackStoreApi();
    const uiApi = useTimelineUIStoreApi();
    const clipId = useTimelineStore(
      (s) => s.clips.find((c) => c.scriptLineId === line.id && c.scriptId === scriptId)?.id
    );
    const selected = useTimelineUIStore(
      (s) => !!clipId && s.selectedClipIds.has(clipId)
    );

    const speaker = cast.find((s) => s.id === line.speakerId) ?? null;
    const status = lineStatus(line, effectiveVoice(line, cast), speed);

    const onTextChange = useCallback(
      (text: string) => patchLine(scriptId, line.id, { text }),
      [patchLine, scriptId, line.id]
    );

    // Backspace in an empty line deletes the line, as in a text editor.
    const onTextKeyDown = useCallback(
      (event: React.KeyboardEvent) => {
        if (event.key !== "Backspace" || line.text !== "") return;
        event.preventDefault();
        removeLine(scriptId, line.id);
      },
      [removeLine, scriptId, line.id, line.text]
    );

    // Focus in a line selects its clip and moves the playhead to it, the way
    // a click on a word does in the transcript.
    const onFocus = useCallback(() => {
      if (!clipId) return;
      const clip = docApi.getState().clips.find((c) => c.id === clipId);
      if (!clip) return;
      playbackApi.getState().seek(clip.startMs);
      uiApi.getState().setSelection([clip.id]);
    }, [clipId, docApi, playbackApi, uiApi]);

    const onVoice = useCallback(async () => {
      try {
        await voiceLine(scriptId, line.id);
      } catch (err) {
        addNotification({
          content: t("i18n-next65.timeline.linkedScript.voiceFailed", {
            error: getErrorMessage(err)
          }),
          type: "error",
          alert: true
        });
      }
    }, [voiceLine, scriptId, line.id, addNotification, t]);

    const voiceTooltip =
      status === "draft"
        ? t("i18n-next65.timeline.linkedScript.voiceDraftTooltip")
        : t("i18n-next65.timeline.linkedScript.voiceStaleTooltip");

    return (
      <FlexColumn
        gap={SPACING.none}
        onFocus={onFocus}
        data-testid="timeline-script-line"
        data-status={status}
        sx={{ pt: showSpeaker ? SPACING.xs : SPACING.none, backgroundColor: selected ? "action.selected" : "transparent" }} className="nt-web-timeline-script-panel-5af65d-sx-9"
      >
        {showSpeaker && speaker ? (
          <Caption
            sx={{ color: speaker.color ?? "text.secondary" }} className="nt-web-timeline-script-panel-5af65d-sx-10"
          >
            {speaker.name}
          </Caption>
        ) : null}
        <FlexRow gap={SPACING.xs} align="flex-start">
          <TextArea
            value={line.text}
            onChange={onTextChange}
            onKeyDown={onTextKeyDown}
            assist={false}
            hideLabel
            label={t("i18n-next65.timeline.linkedScript.lineLabel")}
            placeholder={t("i18n-next65.timeline.linkedScript.linePlaceholder")}
            compact
            fullWidth
            appearance="borderless"
            sx={{ "& .nt-text-field-input": {
                ...TYPOGRAPHY.sans.body,
                color: status === "draft" ? "text.secondary" : "text.primary",
                fontStyle: status === "draft" ? "italic" : "normal"
              } }} className="nt-web-timeline-script-panel-5af65d-sx-11"
          />
          {status !== "voiced" ? (
            <ToolbarIconButton
              icon={<MicNoneIcon fontSize="small" />}
              tooltip={voiceTooltip}
              aria-label={t("i18n-next65.timeline.linkedScript.voiceLabel")}
              variant={status === "stale" ? "primary" : "default"}
              loading={voicing}
              disabled={!line.text.trim()}
              onClick={() => void onVoice()}
            />
          ) : null}
        </FlexRow>
      </FlexColumn>
    );
  }
);
ScriptLineItem.displayName = "ScriptLineItem";

export default TimelineScriptPanel;
