// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Screenshot — lib.browser.Screenshot
export type ScreenshotInputs = {
  /** URL to navigate to before taking screenshot */
  url?: string;
  /** Optional CSS selector for capturing a specific element */
  selector?: string;
  /** Timeout in milliseconds for page navigation */
  timeout?: number;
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
export function screenshot(inputs: ScreenshotInputs): Promise<ScreenshotOutputs> {
  return callNode<ScreenshotOutputs>("lib.browser.Screenshot", inputs);
}
