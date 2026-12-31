import React, { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  TimelineBindingsContext,
  type TimelineBindings,
  type TimelineDrop
} from "@nodetool-ai/timeline-editor/bindings";

import { getSelectedAssetForExplorer } from "../../stores/AssetGridStore";
import useErrorStore, {
  hasNodeError,
  nodeErrorToDisplayString
} from "../../stores/ErrorStore";
import { usePanelStore } from "../../stores/PanelStore";
import { useTimelineStoreApi } from "./TimelineInstance";
import useWorkflowRunsStore from "../../stores/WorkflowRunsStore";
import { useInStudio } from "../../studio/StudioContext";
import { useAddBlockoutSet } from "./hooks/useAddBlockoutSet";
import {
  canDetectClipBeats,
  useDetectClipBeats
} from "./hooks/useDetectClipBeats";
import { useVideoAudioImport } from "./hooks/useVideoAudioImport";
import { AddClipMenu } from "./components/AddClipMenu";
import { revealClipMedia } from "./components/matchFrame";
import { TimelineShortcutsDialog } from "./components/TimelineShortcutsDialog";
import { ClipMediaOffline } from "./components/Tracks/ClipMediaOffline";
import { ReplaceClipAssetDialog } from "./components/Tracks/ReplaceClipAssetDialog";
import {
  ScriptLane,
  ScriptLaneHeader
} from "./components/Tracks/ScriptLane";
import {
  canTransformClip,
  TransformClipDialog
} from "./components/Tracks/TransformClipDialog";
import { SendToWorkflowMenu } from "../../components/workflows/SendToWorkflowMenu";
import { deserializeDragData } from "../../lib/dragdrop";
import { getTimelineAgentHandler } from "./timelineAgentBridge";

function timelineDrop(transfer: DataTransfer): TimelineDrop | null {
  const data = deserializeDragData(transfer);
  switch (data?.type) {
    case "asset":
    case "assets-multiple":
    case "storyboard-shot":
      return data;
    default:
      return null;
  }
}

// A workflow can run several jobs. Only surface errors from its focused run.
function workflowError(workflowId: string): string | null {
  const jobId = useWorkflowRunsStore.getState().focusedJob[workflowId];
  if (!jobId) {
    return null;
  }
  const prefix = `${workflowId}:${jobId}:`;
  for (const [key, error] of Object.entries(useErrorStore.getState().errors)) {
    if (key.startsWith(prefix) && hasNodeError(error)) {
      return nodeErrorToDisplayString(error);
    }
  }
  return null;
}

function subscribeErrors(listener: () => void): () => void {
  const unsubscribeJobs = useWorkflowRunsStore.subscribe((state, previous) => {
    if (state.focusedJob !== previous.focusedJob) {
      listener();
    }
  });
  const unsubscribeErrors = useErrorStore.subscribe((state, previous) => {
    if (state.errors !== previous.errors) {
      listener();
    }
  });
  return () => {
    unsubscribeJobs();
    unsubscribeErrors();
  };
}

export function WebTimelineBindings({ children }: { children: React.ReactNode }) {
  const docApi = useTimelineStoreApi();
  const navigate = useNavigate();
  const inStudio = useInStudio();
  const addBlockoutSet = useAddBlockoutSet();
  const detectClipBeats = useDetectClipBeats();
  const importVideoWithAudio = useVideoAudioImport();

  const bindings = useMemo<TimelineBindings>(
    () => ({
      ScriptLane,
      ScriptLaneHeader,
      TimelineShortcutsDialog,
      AddClipMenu,
      ClipMediaOffline,
      SendToWorkflowMenu,
      ReplaceClipAssetDialog,
      TransformClipDialog,
      deserializeDragData: timelineDrop,
      importVideoWithAudio,
      addBlockoutSet,
      getSelectedAsset() {
        const { activeView } = usePanelStore.getState().panel;
        return activeView === "library" || activeView === "assets"
          ? (getSelectedAssetForExplorer(activeView) ?? undefined)
          : undefined;
      },
      revealClipMedia,
      detectClipBeats,
      canDetectClipBeats,
      canTransformClip,
      workflowError,
      subscribeErrors,
      openWorkflow(workflowId, sequenceId, clipId) {
        void navigate(`/editor/${workflowId}?from=timeline:${sequenceId}:${clipId}`);
      },
      applyOp: (op) => getTimelineAgentHandler(docApi).applyOp(op),
      inStudio
    }),
    [addBlockoutSet, detectClipBeats, docApi, importVideoWithAudio, inStudio, navigate]
  );

  return (
    <TimelineBindingsContext.Provider value={bindings}>
      {children}
    </TimelineBindingsContext.Provider>
  );
}
