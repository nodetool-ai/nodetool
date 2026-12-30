import React, { useContext, useMemo, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import {
  SketchEditor, SketchSurface, SketchSlots, sketchLocale, type SketchAttachmentOptions,
  type SketchEditorSlots, type SketchSurfaceProps
} from "@nodetool-ai/sketch-editor";

import { TransformWithWorkflowView } from "../../../components/assets/TransformWithWorkflowDialog";
import CostEstimateLine from "../../../components/costs/CostEstimateLine";
import { isCommandMenuShortcut } from "../../../components/menus/commandMenuShortcut";
import ImageModelSelect from "../../../components/properties/ImageModelSelect";
import { noteEditorModeSet } from "../../../lib/analytics";
import { deserializeDragData } from "../../../lib/dragdrop/serialization";
import { isGuestPage } from "../../../lib/guestSession";
import { MenuContext } from "../../../providers/MenuProvider";
import { useCommandMenuStore } from "../../../stores/CommandMenuStore";
import { getRememberedModel } from "../../../stores/lastModelStore";
import { useWebEditorHost } from "../../webEditorHost";
import { useDirectGenJob } from "../hooks/useDirectGenJob";
import { useSketchAgentBridge } from "../hooks/useSketchAgentBridge";
import { useSketchCostEstimate } from "../hooks/useSketchCostEstimate";
import { useSketchWorkflowFreshnessCheck } from "../hooks/useSketchWorkflowFreshnessCheck";
import { useSketchEditorMode } from "../stores/SketchEditorMode";
import { useSketchInstance, useSketchSessionStore } from "../stores/SketchInstance";
import { useSketchDockLayoutStore } from "../stores/useSketchDockLayoutStore";
import SketchAgentPanel from "./SketchAgentPanel";
import { getSketchAgentHandler } from "./sketchAgentBridge";
import { ConnectedGeneratedLayerSection } from "./Inspector/ConnectedGeneratedLayerSection";
import { ConnectedGeneratePopover } from "./editor-shell/ConnectedGeneratePopover";
import { CreateGeneratedLayerDialog } from "./Inspector/CreateGeneratedLayerDialog";
import { GenerateSvgLayerDialog, SvgLayerImport } from "./Inspector/VectorLayerPanel";
import { getSegmentationService } from "./sam/SegmentationService";
import { SelectionActionBar } from "./SelectionActionBar";

export type { SketchEditorHandle } from "@nodetool-ai/sketch-editor";

const resizeKey = "nodetool-sketch-canvas-resize-handles";

const canvasResizeHandles = {
  get() {
    try {
      const value = window.localStorage.getItem(resizeKey);
      return value === null || value === "1" || value === "true";
    } catch {
      return true;
    }
  },
  set(enabled: boolean) {
    try {
      window.localStorage.setItem(resizeKey, enabled ? "1" : "0");
    } catch {
      // The preference remains in the current editor when storage is disabled.
    }
  }
};

const Estimate: NonNullable<SketchEditorSlots["Estimate"]> = (props) =>
  <CostEstimateLine {...props} estimate={useSketchCostEstimate()} />;

function Transform({ documentId, ...props }: ComponentProps<NonNullable<SketchEditorSlots["Transform"]>>) {
  const { t } = useTranslation();
  return <TransformWithWorkflowView {...props} aboveFloating apply={documentId ? {
    label: t("transformWithWorkflow.apply.addAsLayer"),
    kinds: ["image"],
    onApply: async (result) => {
      await getSketchAgentHandler(documentId).placeImage({ image: result.uri, name: result.name });
    }
  } : undefined} />;
}

const integrations: SketchEditorSlots = {
  GeneratedLayerSection: ConnectedGeneratedLayerSection,
  GeneratePopover: ConnectedGeneratePopover,
  CreateGeneratedLayerDialog,
  GenerateSvgLayerDialog,
  SvgLayerImport,
  SelectionActionBar,
  Estimate,
  Transform,
  SegmentModelSelect: ({ onChange, ...props }) => (
    <ImageModelSelect {...props} onChange={(value) => {
      if (value.id && value.provider) {
        onChange({ id: value.id, provider: value.provider, name: value.name || value.id });
      }
    }} />
  ),
  rememberedModel: () => {
    const model = getRememberedModel("image");
    return model?.model && model.provider ? { model: model.model, provider: model.provider } : null;
  },
  canvasResizeHandles,
  onModeChange: noteEditorModeSet,
  readDroppedAsset(data) {
    const drag = deserializeDragData(data);
    return drag?.type === "asset" ? drag.payload : null;
  },
  isCommandMenuShortcut,
  registerCommands(commands) {
    return useCommandMenuStore.getState().registerContextGroup("Sketch", commands);
  }
};

interface Props extends SketchSurfaceProps {
  active?: boolean;
  readOnly?: boolean;
  attachment?: SketchAttachmentOptions;
}

export default function WebSketchEditor({ documentId, active = true, readOnly, attachment, ...surface }: Props) {
  const instance = useSketchInstance();
  const sessionId = useSketchSessionStore((state) => state.documentId);
  useSketchAgentBridge(sessionId);
  useSketchWorkflowFreshnessCheck(sessionId);

  const base = useWebEditorHost();
  const host = useMemo(() => readOnly ? { ...base, readOnly: true } : base, [base, readOnly]);
  const menu = useContext(MenuContext);
  const dockStore = useSketchDockLayoutStore();
  const { mode, setMode } = useSketchEditorMode();
  const directGeneration = useDirectGenJob();
  const slots = useMemo<SketchEditorSlots>(() => ({
    ...integrations, dockStore, mode, setMode, directGeneration,
    Assistant: isGuestPage() ? undefined : SketchAgentPanel,
    segmentation: getSegmentationService(),
    subscribeMenu: menu ? (listener) => {
      menu.registerHandler(listener);
      return () => menu.unregisterHandler(listener);
    } : undefined
  }), [directGeneration, dockStore, menu, mode, setMode]);

  if (!documentId || !attachment) {
    return (
      <EditorLocaleProvider {...sketchLocale}>
        <SketchSlots.Provider value={slots}>
          <SketchSurface {...surface} documentId={documentId} />
        </SketchSlots.Provider>
      </EditorLocaleProvider>
    );
  }
  return <SketchEditor {...surface} documentId={documentId} host={host} instance={instance}
    active={active} slots={slots} attachment={attachment} />;
}
