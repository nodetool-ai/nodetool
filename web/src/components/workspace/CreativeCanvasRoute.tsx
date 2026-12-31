/**
 * Standalone `/canvas/:canvasId` route wrapper that injects the web editor-host
 * services into `CreativeCanvasPage`.
 */

import React from "react";
import CreativeCanvasPage from "../creative_canvas/CreativeCanvasPage";
import { WebCreativeCanvasHostProvider } from "./creativeCanvasHostBridge";

const CreativeCanvasRoute = (): React.ReactElement => (
  <WebCreativeCanvasHostProvider>
    <CreativeCanvasPage />
  </WebCreativeCanvasHostProvider>
);

export default CreativeCanvasRoute;
