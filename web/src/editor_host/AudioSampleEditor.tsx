import { type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import AutoFixHighOutlinedIcon from "@mui/icons-material/AutoFixHighOutlined";
import {
  AudioEditor,
  type AudioAgentHandler,
  type AudioDocumentControls,
  type AudioEditorProps
} from "@nodetool-ai/audio-editor";

import type { Asset } from "../stores/ApiTypes";
import { useAssetStore } from "../stores/AssetStore";
import { useDocumentDraftStore } from "../stores/DocumentDraftStore";
import {
  MenuItemPrimitive,
  SaveStatus,
  UndoRedoButtons,
  type DocumentBarRender
} from "../components/ui_primitives";
import {
  DocumentMoreMenu,
  DocumentSaveButton,
  explicitSaveStatus
} from "../components/workspace/documentBarParts";
import { TransformWithWorkflowView } from "../components/assets/TransformWithWorkflowDialog";
import { transformSourceFromAsset } from "../components/assets/transformWorkflow";
import ReportBugButton from "../components/support/ReportBugButton";
import { setAudioAgentHandler } from "./audioAgentBridge";
import { useWebEditorHost } from "./webEditorHost";

interface AudioSampleEditorProps extends Pick<
  AudioEditorProps,
  "onClose" | "active" | "onSaveSample" | "initialSelection"
> {
  asset: Asset;
  documentBar?: DocumentBarRender;
  serveAgentTools?: boolean;
}

function registerAgent(id: string, handler: AudioAgentHandler): () => void {
  setAudioAgentHandler(id, handler);
  return () => setAudioAgentHandler(id, null);
}

function setDraftDirty(id: string, dirty: boolean): void {
  useDocumentDraftStore.getState().setDirty(`audio:${id}`, dirty);
}

function refreshAsset({
  id,
  parent_id
}: Pick<Asset, "id" | "parent_id">): void {
  const { invalidateQueries } = useAssetStore.getState();
  invalidateQueries(["asset", id]);
  if (parent_id) {
    invalidateQueries(["assets", { parent_id }]);
  }
}

function renderDocumentBar(
  render: DocumentBarRender,
  transformLabel: string,
  controls?: AudioDocumentControls
): ReturnType<DocumentBarRender> {
  if (!controls) {
    return render({});
  }
  const { save, saving, dirty, undo, redo, canUndo, canRedo, transform } =
    controls;
  return render({
    status: (
      <SaveStatus
        state={explicitSaveStatus(controls)}
        onRetry={() => void save()}
      />
    ),
    history: (
      <UndoRedoButtons
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={undo}
        onRedo={redo}
      />
    ),
    actions: (
      <>
        <DocumentSaveButton
          onSave={() => void save()}
          saving={saving}
          disabled={!dirty}
        />
        {transform && (
          <DocumentMoreMenu
            items={(close) => [
              <MenuItemPrimitive
                key="transform"
                label={transformLabel}
                icon={<AutoFixHighOutlinedIcon fontSize="small" />}
                onClick={() => {
                  close();
                  transform();
                }}
              />
            ]}
          />
        )}
      </>
    )
  });
}

/** Workspace actions stay with the application, including edits made by the assistant. */
export default function AudioSampleEditor({
  asset,
  documentBar,
  serveAgentTools,
  onSaveSample,
  ...options
}: AudioSampleEditorProps): ReactElement {
  const host = useWebEditorHost();
  const { t } = useTranslation();
  const transformLabel = t("transformWithWorkflow.open");

  const source = transformSourceFromAsset(asset);
  return (
    <AudioEditor
      {...options}
      host={host}
      documentId={asset.id}
      name={asset.name}
      sourceUri={asset.get_url}
      sourceUpdatedAt={asset.updated_at}
      globalShortcuts
      onSaveSample={onSaveSample}
      onAssetReplaced={refreshAsset}
      onDirtyChange={onSaveSample ? undefined : setDraftDirty}
      slots={{
        documentBar: documentBar
          ? (controls) =>
              renderDocumentBar(documentBar, transformLabel, controls)
          : undefined,
        registerAgent: serveAgentTools ? registerAgent : undefined,
        workflow: source
          ? ({ editedWav, close, apply }) => (
              <TransformWithWorkflowView
                source={
                  editedWav
                    ? { ...source, assetId: undefined, uri: editedWav }
                    : source
                }
                onClose={close}
                apply={{
                  label: t("transformWithWorkflow.apply.replaceAudio"),
                  kinds: ["audio"],
                  onApply: (result) => apply(result.uri)
                }}
              />
            )
          : undefined,
        report: (summary, errorText) => (
          <ReportBugButton
            context={{ source: "operation-failure", summary, errorText }}
          />
        )
      }}
    />
  );
}
