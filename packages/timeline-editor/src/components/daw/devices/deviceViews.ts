import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import type { MidiInstrument } from "@nodetool-ai/timeline";

export { fxView, type FxDeviceViewProps } from "./fxViews.js";

export interface InstrumentDeviceViewProps {
  trackId: string;
}

type InstrumentView = LazyExoticComponent<ComponentType<InstrumentDeviceViewProps>>;

const instrumentViews = Object.freeze<Partial<Record<MidiInstrument["type"], InstrumentView>>>({
  drum: lazy(() => import("./Dr1DeviceView.js")),
  bass: lazy(() => import("./Bl1DeviceView.js")),
  wavetable: lazy(() => import("./Wt1DeviceView.js")),
  vst: lazy(() => import("./VstDeviceView.js"))
});

export function instrumentView(
  type: MidiInstrument["type"] | undefined
): InstrumentView | null {
  return type ? instrumentViews[type] ?? null : null;
}
