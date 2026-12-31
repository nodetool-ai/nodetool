import React from "react";
import { SketchRenderer, type SketchRendererProps } from "@nodetool-ai/sketch-editor/canvas";
import { WebEditorHostProvider } from "../../webEditorHost";

export type { SketchRendererProps };

export default function WebSketchRenderer(props: SketchRendererProps): React.ReactElement {
  return <WebEditorHostProvider><SketchRenderer {...props} /></WebEditorHostProvider>;
}
