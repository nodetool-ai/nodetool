/**
 * The audio editor opened on a timeline clip's audio. Saving stores the edit
 * as a new WAV asset and points the clip at it (one undoable step), so the
 * source asset and any other clip that plays it keep their audio.
 */

import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import {
  encodeWav,
  type AudioSample
} from "@nodetool-ai/editor-kit/audioSample";
import type { Selection } from "@nodetool-ai/audio-editor";
import { useAssetStore } from "../stores/AssetStore";
import { useAssetById } from "../serverState/useAssetById";
import DocumentLoadStatus from "../components/workspace/DocumentLoadStatus";
import { Box, Dialog } from "../components/ui_primitives";
import AudioSampleEditor from "./AudioSampleEditor";
import { useWebEditorHost } from "./webEditorHost";
import "./ClipAudioEditorDialog.css";

interface ClipAudioEditorDialogProps {
  clipId: string;
  clipName: string;
  assetId: string;
  /** The clip's window into its source, selected when the editor opens. */
  sourceWindow?: Selection;
  replaceClipOutput: (clipId: string, assetId: string) => void;
  onClose: () => void;
}

const stripExtension = (name: string): string => name.replace(/\.[^./]+$/, "");

const ClipAudioEditorDialog = ({
  clipId,
  clipName,
  assetId,
  sourceWindow,
  replaceClipOutput,
  onClose
}: ClipAudioEditorDialogProps) => {
  const { t } = useTranslation();
  const { data: asset, isPending, refetch } = useAssetById(assetId);
  const host = useWebEditorHost();

  const saveAsNewAsset = useCallback(
    async (sample: AudioSample): Promise<boolean> => {
      const base = stripExtension(
        asset?.name || clipName || t("pass3_23.audioEditor.audioFallback")
      );
      const file = new File(
        [encodeWav(sample)],
        `${base} ${t("pass3_23.audioEditor.editedSuffix")}.wav`,
        {
          type: "audio/wav"
        }
      );
      try {
        const stored = await host.media.upload(file, {
          parentId: asset?.parent_id ?? undefined,
          projectId: asset?.project_id ?? host.projectId ?? undefined
        });
        replaceClipOutput(clipId, stored.id);
        useAssetStore.getState().invalidateQueries(["assets"]);
        host.notify.notify({
          severity: "success",
          message: t("pass3_23.audioEditor.saved")
        });
        return true;
      } catch (error) {
        host.notify.notify({
          severity: "error",
          message: t("pass3_23.audioEditor.saveFailed", {
            error: error instanceof Error ? error.message : String(error)
          })
        });
        return false;
      }
    },
    [asset, clipName, clipId, host, replaceClipOutput, t]
  );

  const title = t("pass3_23.audioEditor.title", {
    name: clipName || asset?.name || t("pass3_23.audioEditor.clipFallback")
  });

  return (
    <Dialog open onClose={onClose} title={title} variant="fullscreen">
      <Box className="nt-web-clip-audio-editor-dialog-760314-sx-1">
        {asset ? (
          <AudioSampleEditor
            asset={asset}
            onClose={onClose}
            onSaveSample={saveAsNewAsset}
            initialSelection={sourceWindow}
          />
        ) : (
          <DocumentLoadStatus
            state={isPending ? "loading" : "error"}
            label={t("pass3_23.audioEditor.assetLabel")}
            onRetry={() => void refetch()}
            onClose={onClose}
            closeLabel={t("pass3_23.audioEditor.close")}
          />
        )}
      </Box>
    </Dialog>
  );
};

export default ClipAudioEditorDialog;
