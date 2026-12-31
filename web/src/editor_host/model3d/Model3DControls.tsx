import { useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import type {
  Model3DSlots,
  ModelCommand,
  ModelWorkflowProps
} from "@nodetool-ai/model3d-editor";
import { registerComboCallback } from "../../stores/KeyPressedStore";
import { useContextCommands } from "../../hooks/useContextCommands";
import { useNotificationStore } from "../../stores/NotificationStore";
import { TransformWithWorkflowView } from "../../components/assets/TransformWithWorkflowDialog";
import {
  blobToDataUri,
  type TransformApplyAction
} from "../../components/assets/transformWorkflow";
import ReportBugButton from "../../components/support/ReportBugButton";
import {
  deserializeDragData,
  DRAG_DATA_MIME
} from "../../lib/dragdrop/serialization";
import { saveBlobAsFile } from "../../utils/downloadResponse";
import {
  resolveMediaUri,
  resolveStaticMediaUri
} from "../../utils/resolveMediaUri";
import { setModel3DToolHandler } from "./model3DToolBridge";
import AiRenderPanel from "./AiRenderPanel";
import BlenderRenderPanel from "./BlenderRenderPanel";
import Model3DChatPanel from "./Model3DChatPanel";

function Commands({
  heading,
  commands,
  active
}: {
  heading: string;
  commands: ModelCommand[];
  active: boolean;
}): null {
  useContextCommands(heading, commands, active);
  return null;
}

function Workflow({
  file,
  name,
  onClose,
  onImport
}: ModelWorkflowProps): ReactElement | null {
  const { t } = useTranslation();
  const [uri, setUri] = useState<string>();
  const apply = useMemo<TransformApplyAction>(
    () => ({
      label: t("transformWithWorkflow.apply.addToScene"),
      kinds: ["model3d"],
      async onApply(result) {
        const url = await resolveMediaUri(result.uri);
        if (!url) {
          throw new Error(
            t("i18n-cont-model-editor-11.modelEditor.errors.readModel")
          );
        }
        onImport(url, result.name);
      }
    }),
    [onImport, t]
  );
  useEffect(() => {
    let active = true;
    void blobToDataUri(file)
      .then((value) => {
        if (active) {
          setUri(value);
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          useNotificationStore.getState().addNotification({
            type: "error",
            content: cause instanceof Error ? cause.message : String(cause)
          });
          onClose();
        }
      });
    return () => {
      active = false;
    };
  }, [file, onClose]);
  return uri ? (
    <TransformWithWorkflowView
      source={{ kind: "model3d", name, uri }}
      apply={apply}
      onClose={onClose}
    />
  ) : null;
}

export const model3DControls: Model3DSlots = {
  storage: {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value)
  },
  registerShortcut: registerComboCallback,
  registerAgent: setModel3DToolHandler,
  assistant: Model3DChatPanel,
  commands: Commands,
  aiRender: AiRenderPanel,
  blenderRender: BlenderRenderPanel,
  reportError: ReportBugButton,
  workflow: Workflow,
  download: saveBlobAsFile,
  drag: {
    mime: DRAG_DATA_MIME,
    read(data) {
      const item = deserializeDragData(data);
      if (item?.type === "asset") {
        return {
          name: item.payload.name,
          url: resolveStaticMediaUri(item.payload.get_url) || null
        };
      }
      if (item?.type === "example-model") {
        return {
          name: item.payload.file,
          url: resolveStaticMediaUri(item.payload.uri) || null
        };
      }
      return undefined;
    }
  }
};
