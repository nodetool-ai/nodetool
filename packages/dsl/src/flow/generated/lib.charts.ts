// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, DataframeRef } from "../../types.js";

// Chart Renderer — lib.charts.ChartRenderer
export type ChartRendererInputs = {
  /** The chart configuration to render. */
  chart_config?: unknown;
  /** The width of the chart in pixels. */
  width?: number;
  /** The height of the chart in pixels. */
  height?: number;
  /** The data to visualize as a pandas DataFrame. */
  data?: DataframeRef;
  /** Background color of the chart (CSS color string). */
  background_color?: string;
  /** Whether to use tight layout for margins. */
  trim_margins?: boolean;
};

export interface ChartRendererOutputs {
  output: ImageRef;
}

/**
 * Node responsible for rendering chart configurations into image format using seaborn.
 * chart, seaborn, plot, visualization, data
 */
export function chartRenderer(inputs: ChartRendererInputs): Promise<ChartRendererOutputs> {
  return callNode<ChartRendererOutputs>("lib.charts.ChartRenderer", inputs);
}
