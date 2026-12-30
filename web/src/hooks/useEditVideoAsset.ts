/**
 * Open a video asset for editing in the timeline editor.
 *
 * A video carries a `timeline_id` when it was rendered from a timeline — in
 * that case "edit" reopens the underlying sequence. Otherwise there is no
 * sequence to edit, so we wrap the video as a single imported clip in a fresh
 * timeline and open that instead ("Create timeline from video"). That
 * timeline is remembered on this device, so pressing Edit on the same video
 * again reopens it instead of making another one.
 */

import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { makeTrack } from "@nodetool-ai/timeline";
import type { Asset } from "../stores/ApiTypes";
import { trpcClient } from "../trpc/client";
import {
  useWorkspaceTabsStore,
  creationProjectId
} from "../stores/WorkspaceTabsStore";
import { useNotificationStore } from "../stores/NotificationStore";
import { assetToClip } from "@nodetool-ai/timeline-editor/components/dnd/assetToClipAdapter";
import { newDocumentId } from "../lib/newDocumentId";

const WRAP_TIMELINES_KEY = "nodetool-video-edit-timelines";

type WrapTimelines = Record<string, string>;

const readWrapTimelines = (): WrapTimelines => {
  try {
    const raw = window.localStorage.getItem(WRAP_TIMELINES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? (parsed as WrapTimelines) : {};
  } catch {
    return {};
  }
};

const writeWrapTimeline = (assetId: string, timelineId: string | null): void => {
  try {
    const links = readWrapTimelines();
    if (timelineId) {
      links[assetId] = timelineId;
    } else {
      delete links[assetId];
    }
    window.localStorage.setItem(WRAP_TIMELINES_KEY, JSON.stringify(links));
  } catch {
    // Storage full or blocked: the next Edit makes a new timeline.
  }
};

/** The timeline an earlier Edit made for this video, if it still exists. */
const existingWrapTimeline = async (
  assetId: string
): Promise<{ id: string; name: string } | null> => {
  const timelineId = readWrapTimelines()[assetId];
  if (!timelineId) {
    return null;
  }
  try {
    const sequence = await trpcClient.timeline.get.query({ id: timelineId });
    return { id: sequence.id, name: sequence.name };
  } catch {
    writeWrapTimeline(assetId, null);
    return null;
  }
};

export const useEditVideoAsset = (
  projectId?: string
): ((asset: Asset) => Promise<void>) => {
  const navigate = useNavigate();
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const addNotification = useNotificationStore((state) => state.addNotification);

  return useCallback(
    async (asset: Asset) => {
      try {
        const scopedProjectId =
          asset.project_id ?? projectId ?? creationProjectId();
        if (asset.timeline_id) {
          openTab({
            type: "timeline",
            ref: asset.timeline_id,
            mode: "edit",
            title: asset.name || "Timeline",
            projectId: scopedProjectId
          });
          navigate("/workspace");
          return;
        }

        const existing = await existingWrapTimeline(asset.id);
        if (existing) {
          openTab({
            type: "timeline",
            ref: existing.id,
            mode: "edit",
            title: existing.name || asset.name || "Timeline",
            projectId: scopedProjectId
          });
          navigate("/workspace");
          return;
        }

        const sequence = await trpcClient.timeline.create.mutate({
          id: newDocumentId(),
          name: asset.name || "Untitled video",
          projectId: scopedProjectId
        });
        const track = makeTrack({ type: "video", index: 0, name: "Video" });
        const clip = assetToClip(asset, track.id, 0);
        await trpcClient.timeline.update.mutate({
          id: sequence.id,
          document: { tracks: [track], clips: [clip], markers: [] }
        });
        writeWrapTimeline(asset.id, sequence.id);
        openTab({
          type: "timeline",
          ref: sequence.id,
          mode: "edit",
          title: sequence.name || asset.name || "Timeline",
          projectId: scopedProjectId
        });
        navigate("/workspace");
      } catch (error) {
        console.error("Failed to open video in timeline editor", error);
        addNotification({
          type: "error",
          content: "Failed to open video in the timeline editor",
          alert: true
        });
      }
    },
    [navigate, openTab, addNotification, projectId]
  );
};
