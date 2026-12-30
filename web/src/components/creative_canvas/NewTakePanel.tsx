/**
 * The last step before a new take: a language model turns the notes into the
 * take's direction, the creator reads and changes it, sees the price, and
 * renders. Nothing is paid for before that button.
 */

import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  takeNotesOf,
  type ClipVersion,
  type Shot
} from "@nodetool-ai/protocol";

import { useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { addRenderingTake } from "./takes";
import type { TakeItem } from "./types";
import { useRevealCards } from "./useShowTakes";
import { useRenderTake } from "../../editor_host/storyboard/useRenderTake";
import { useStoryboardGenerationStore } from "../../editor_host/storyboard/StoryboardGenerationStore";
import { writeTakeDirection } from "../../editor_host/storyboard/takeActions";
import { getErrorMessage } from "../../utils/errorHandling";
import { EditorButton } from "../editor_ui";
import { markedFrameDataUrl } from "../../editor_host/storyboard/clipEdit/clipEditView";
import { captureFrameAt } from "../../editor_host/storyboard/lastFrame";
import ErrorBanner from "../support/ErrorBanner";
import {
  Caption,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  SPACING,
  Text,
  TextInput
} from "../ui_primitives";

export interface NewTakePanelProps {
  item: TakeItem;
  shot: Shot;
  /** The take the notes are on. Absent for the first clip from a still. */
  take?: ClipVersion;
  /** The take's video, resolved, for the frames the notes sit on. */
  videoUrl: string | undefined;
  clipSeconds: number;
  onClose: () => void;
}

/** The marked frames, by note id. A frame that cannot be read is left out. */
const notePictures = async (
  videoUrl: string | undefined,
  shot: Shot,
  takeAssetId: string
): Promise<Map<string, string>> => {
  const pictures = new Map<string, string>();
  if (!videoUrl) {
    return pictures;
  }
  const color = getComputedStyle(document.documentElement)
    .getPropertyValue("--palette-warning-main")
    .trim();
  for (const note of takeNotesOf(shot, takeAssetId)) {
    try {
      const frame = await captureFrameAt(videoUrl, note.seconds, "note.png");
      pictures.set(note.id, await markedFrameDataUrl(frame, note.marks, color));
    } catch (error) {
      console.warn("New take: the frame of a note could not be read.", error);
    }
  }
  return pictures;
};

const NewTakePanelInner = ({
  item,
  shot,
  take,
  videoUrl,
  clipSeconds,
  onClose
}: NewTakePanelProps): React.ReactElement => {
  const { i18n } = useTranslation();
  const store = useCreativeCanvasStoreApi();
  const reveal = useRevealCards();
  // A later take starts from the same still as the clip it repairs.
  const stillAssetId = item.stillAssetId ?? take?.take?.still_asset_id;
  const busy = useStoryboardGenerationStore((state) => {
    const status = state.shotJobs[shot.id]?.status;
    return status === "queued" || status === "running";
  });
  const { prompt, modelName, seconds, cost, blocker, send } = useRenderTake(
    item.storyboardId,
    shot,
    stillAssetId
  );
  const [direction, setDirection] = useState<string | null>(take ? null : "");
  const [written, setWritten] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The direction is written once, from the notes as they were on opening. A
  // later change of the notes must not replace words the creator edited.
  const opened = useRef({ shot, take, videoUrl, clipSeconds, prompt });
  useEffect(() => {
    const controller = new AbortController();
    const from = opened.current;
    const watched = from.take;
    if (!watched) {
      return;
    }
    void (async () => {
      try {
        const pictures = await notePictures(
          from.videoUrl,
          from.shot,
          watched.asset_id ?? ""
        );
        const result = await writeTakeDirection(
          { boardId: item.storyboardId, shotId: item.shotId },
          watched,
          { prompt: from.prompt, clipSeconds: from.clipSeconds, pictures },
          controller.signal
        );
        if (!controller.signal.aborted) {
          setDirection(result.text);
          setWritten(result.written);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setDirection("");
          setError(getErrorMessage(err, "Could not write the direction."));
        }
      }
    })();
    return () => controller.abort();
  }, [item.storyboardId, item.shotId]);

  const render = useCallback(async (): Promise<void> => {
    const takeId = crypto.randomUUID();
    setSending(true);
    setError(null);
    try {
      await send({
        id: takeId,
        from_asset_id: take?.asset_id ?? stillAssetId ?? "",
        note_ids: takeNotesOf(shot, take?.asset_id ?? "").map((note) => note.id),
        direction: direction?.trim() ?? "",
        ...(stillAssetId && { still_asset_id: stillAssetId })
      });
      if (!take) {
        // This card is the step: it becomes the clip.
        store.getState().updateItem(item.id, { takeId }, false);
        return;
      }
      reveal([item.id, addRenderingTake(store, item, takeId)]);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, "Could not start the take."));
      setSending(false);
    }
  }, [send, take, stillAssetId, shot, direction, store, item, reveal, onClose]);

  const price =
    cost === null
      ? null
      : new Intl.NumberFormat(i18n.language, {
          style: "currency",
          currency: "USD"
        }).format(cost);
  const length = new Intl.NumberFormat(i18n.language, {
    maximumFractionDigits: 1
  }).format(seconds);

  return (
    <FlexColumn gap={SPACING.md} data-testid="new-take-panel">
      {direction === null ? (
        <FlexRow sx={{ alignItems: "center", gap: SPACING.sm }}>
          <LoadingSpinner size="small" />
          <Text size="small" color="secondary">
            Writing the direction from your notes…
          </Text>
        </FlexRow>
      ) : (
        <TextInput
          autoFocus
          multiline
          minRows={3}
          maxRows={10}
          size="small"
          label={take ? "Direction for the new take" : "What happens in this clip"}
          placeholder={
            take
              ? "What must be different in this take? Leave it empty to try again with the same prompt."
              : (shot.action ?? "")
          }
          helperText={
            !take
              ? "Added to the shot's own words. You can leave it empty."
              : written
              ? "Added to the clip's prompt. Change it as you like."
              : "No language model answered, so these are your notes as you wrote them."
          }
          value={direction}
          disabled={sending}
          onChange={(event) => setDirection(event.target.value)}
        />
      )}
      {error && (
        <ErrorBanner
          report={{
            source: "manual",
            summary: "A new take could not start",
            errorText: error
          }}
        >
          {error}
        </ErrorBanner>
      )}
      {busy && (
        <Caption color="secondary">
          Another clip of this shot is rendering. Wait until it is done.
        </Caption>
      )}
      {blocker && <Caption color="warning">{blocker}</Caption>}
      <FlexRow sx={{ alignItems: "center", gap: SPACING.sm }}>
        <Caption color="secondary" sx={{ flex: 1 }}>
          {[modelName, `${length} s`, price ? null : "price unknown"]
            .filter(Boolean)
            .join(" · ")}
        </Caption>
        <EditorButton size="small" onClick={onClose} disabled={sending}>
          Cancel
        </EditorButton>
        <EditorButton
          size="small"
          variant="contained"
          disabled={direction === null || sending || busy || blocker !== null}
          onClick={() => void render()}
        >
          {[take ? "Render take" : "Render clip", price].filter(Boolean).join(" · ")}
        </EditorButton>
      </FlexRow>
    </FlexColumn>
  );
};

export const NewTakePanel = memo(NewTakePanelInner);
