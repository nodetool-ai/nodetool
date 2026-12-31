/**
 * ConnectedGeneratedLayerSection
 *
 * Renders the "Generated Layer" inspector section only when the active layer
 * has a generated-layer binding. Subscribes directly to the sketch store and
 * the layer-bindings store so SketchEditor doesn't need to.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";

import { CollapsibleSection, InspectorSectionTitle } from "../../../../components/ui_primitives";
import { useSketchStore } from "../../stores/SketchInstance";
import { useLayerBinding } from "../../stores/SketchSessionStore";
import { SketchAIToolbar } from "./SketchAIToolbar";
import { VectorLayerPanel } from "./VectorLayerPanel";
import { SketchInspector } from "./SketchInspector";
import "./ConnectedGeneratedLayerSection.css";

interface ConnectedGeneratedLayerSectionProps {
  /** Shown instead of nothing when the active layer has no vector or generation settings. */
  emptyState?: React.ReactNode;
}

const ConnectedGeneratedLayerSectionInner: React.FC<ConnectedGeneratedLayerSectionProps> = ({ emptyState = null }) => {
  const { t } = useTranslation();
  const activeLayerId = useSketchStore((s) => s.document.activeLayerId);
  const binding = useLayerBinding(activeLayerId);

  const layer = useSketchStore((s) => s.document.layers.find((entry) => entry.id === activeLayerId));
  if (layer?.type === "vector") {
    return (
      <CollapsibleSection
        title={<InspectorSectionTitle title={t("screens4_25.sketch.generatedLayerSection.vectorLayer")} />}
        defaultOpen
        compact
        className="nt-web-connected-generated-layer-section"
      >
        <VectorLayerPanel key={layer.id} layer={layer} />
      </CollapsibleSection>
    );
  }
  if (!binding) {
    return emptyState;
  }

  const isWorkflowBound = !binding.kind || binding.kind === "workflow";
  // Direct-gen layers (text-to-image / image-to-image) share the "Prompt"
  // section, matching the timeline inspector; workflow-bound layers keep
  // their own label.
  const titleText = isWorkflowBound
    ? t("screens4_25.sketch.generatedLayerSection.generatedLayer")
    : t("screens4_25.sketch.generatedLayerSection.prompt");

  return (
    <CollapsibleSection
      title={<InspectorSectionTitle title={titleText} />}
      defaultOpen
      compact
      className="nt-web-connected-generated-layer-section"
    >
      {/* SketchAIToolbar (inpaint/regen) is workflow-binding only. */}
      {isWorkflowBound && <SketchAIToolbar />}
      <SketchInspector />
    </CollapsibleSection>
  );
};

export const ConnectedGeneratedLayerSection = memo(
  ConnectedGeneratedLayerSectionInner
);
ConnectedGeneratedLayerSection.displayName = "ConnectedGeneratedLayerSection";
