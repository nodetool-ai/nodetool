import { useEffect, type ReactElement } from "react";
import { FlexColumn } from "@nodetool-ai/ui";
import { useTimelineStore } from "./stores/TimelineInstance.js";
import { TimelineSimpleModeContext } from "./stores/TimelineEditorMode.js";
import { TracksRegion } from "./components/Tracks/TracksRegion.js";
import { PreviewArea } from "./components/preview/PreviewArea.js";
import { ensureBundledFontsLoaded } from "./components/preview/fontLoading.js";
import type { LiveDeviceFactories } from "./components/daw/devices/liveDevice.js";
import "./styles.css";

interface TimelineLayoutProps {
  readonly tracksHeight?: number;
  readonly liveDevices?: LiveDeviceFactories;
}

export default function TimelineLayout({ tracksHeight = 240, liveDevices }: TimelineLayoutProps): ReactElement {
  const fps = useTimelineStore(state => state.fps);
  const width = useTimelineStore(state => state.width);
  const height = useTimelineStore(state => state.height);
  useEffect(() => { void ensureBundledFontsLoaded(); }, []);
  return (
    <TimelineSimpleModeContext.Provider value={true}>
      <FlexColumn fullWidth fullHeight className="nt-timeline-layout">
        <FlexColumn className="nt-timeline-layout-preview">
          <PreviewArea liveDevices={liveDevices} fps={fps} sequenceWidth={width} sequenceHeight={height} />
        </FlexColumn>
        <TracksRegion heightPx={tracksHeight} />
      </FlexColumn>
    </TimelineSimpleModeContext.Provider>
  );
}
