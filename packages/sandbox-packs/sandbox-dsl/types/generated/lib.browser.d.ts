// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type ScreenshotInputs = {
    /** URL to navigate to before taking screenshot */
    url?: Connectable<string>;
    /** Optional CSS selector for capturing a specific element */
    selector?: Connectable<string>;
    /** Timeout in milliseconds for page navigation */
    timeout?: Connectable<number>;
};
export interface ScreenshotOutputs {
    output: ImageRef;
}
/**
 * Takes a screenshot of a web page or specific element.
 * browser, screenshot, capture, image
 *
 * Use cases:
 * - Capture visual representation of web pages
 * - Document specific UI elements
 * - Create visual records of web content
 */
export declare function screenshot(inputs: ScreenshotInputs, options?: NodeOptions): NodeWithOutputs<ScreenshotOutputs, "output">;
