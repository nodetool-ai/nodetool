// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, DataframeRef } from "../types.js";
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
export declare function chartRenderer(inputs: ChartRendererInputs, options?: NodeOptions): NodeWithOutputs<ChartRendererOutputs, "output">;
