/**
 * The BL-1 editor for one bass track: FableSynth's oscillator, sub, filter,
 * envelopes, LFO, accent and slide, FX chain, patch browser and keys, bound
 * to the track's instrument. Knob drags write the document once per frame,
 * with one undo entry per drag; the keys play the track's live device.
 */

import React, { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  useTimelinePlaybackStoreApi,
  useTimelineStoreApi
} from "../../../stores/TimelineInstance.js";
import { BassStoreProvider } from "../fablesynth/bass/bassStoreContext.js";
import { BassDeviceBody } from "../fablesynth/bass/components/BassDeviceBody.js";
import { Header } from "../fablesynth/bass/components/Header.js";
import { createBassStore } from "../fablesynth/bass/store.js";
import type { InstrumentDeviceViewProps } from "./deviceViews.js";

import "../fablesynth/bass/bl1Base.css";
import "../fablesynth/bass/bass.css";

export default function Bl1DeviceView({ trackId }: InstrumentDeviceViewProps): React.JSX.Element {
  const { t } = useTranslation();
  const doc = useTimelineStoreApi();
  const playback = useTimelinePlaybackStoreApi();
  const store = useMemo(
    () => createBassStore({ trackId, doc, playback }),
    [trackId, doc, playback]
  );

  useEffect(() => store.getState().start(), [store]);

  return (
    <BassStoreProvider store={store}>
      <div className="fablesynth fablesynth-bl1" data-device="bl1" data-track-id={trackId}>
        <main className="bass-rack" aria-label={t("i18n-next77.bl1.ariaLabel")}>
          <Header />
          <BassDeviceBody />
        </main>
      </div>
    </BassStoreProvider>
  );
}
