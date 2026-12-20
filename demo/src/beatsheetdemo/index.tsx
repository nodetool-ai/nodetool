import React from "react";
import { Composition, registerRoot } from "remotion";
import {
  BEAT_SHEET_DEMO_FPS,
  BEAT_SHEET_DEMO_FRAMES,
  BeatSheetDemo
} from "./BeatSheetDemo";

const BeatSheetDemoRoot: React.FC = () => (
  <Composition
    id="BeatSheetDemo"
    component={BeatSheetDemo}
    durationInFrames={BEAT_SHEET_DEMO_FRAMES}
    fps={BEAT_SHEET_DEMO_FPS}
    width={1920}
    height={1080}
  />
);

registerRoot(BeatSheetDemoRoot);
