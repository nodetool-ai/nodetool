// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, DataframeRef } from "../types.js";

// Chart Renderer — lib.charts.ChartRenderer
export type ChartRendererInputs = {
  /** The chart configuration to render. */
  chart_config?: Connectable<unknown>;
  /** The width of the chart in pixels. */
  width?: Connectable<number>;
  /** The height of the chart in pixels. */
  height?: Connectable<number>;
  /** The data to visualize as a pandas DataFrame. */
  data?: Connectable<DataframeRef>;
  /** Background color of the chart (CSS color string). */
  background_color?: Connectable<string>;
  /** Whether to use tight layout for margins. */
  trim_margins?: Connectable<boolean>;
};

export interface ChartRendererOutputs {
  output: ImageRef;
}

/**
 * Node responsible for rendering chart configurations into image format using seaborn.
 * chart, seaborn, plot, visualization, data
 */
export function chartRenderer(inputs: ChartRendererInputs, options?: NodeOptions): NodeWithOutputs<ChartRendererOutputs, "output"> {
  return createNode("lib.charts.ChartRenderer", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
