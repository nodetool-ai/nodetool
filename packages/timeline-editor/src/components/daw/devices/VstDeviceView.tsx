import { lazy, Suspense, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { AlertBanner, Caption } from "@nodetool-ai/ui";
import { useTimelineInstance } from "../../../stores/TimelineInstance.js";
import type { InstrumentDeviceViewProps } from "./deviceViews.js";

const DefaultVstDevice = lazy(() => import("./VstInstrument.js"));

/** Only hosts with a plug-in bridge can display a VST instrument. */
export default function VstDeviceView({ trackId }: InstrumentDeviceViewProps): ReactElement {
  const { t } = useTranslation();
  const { vst, VstDevice } = useTimelineInstance().services;
  if (!vst) {
    return (
      <AlertBanner severity="info" compact data-testid="vst-desktop-only">
        {t("i18n-next59.vst.desktopOnly")}
      </AlertBanner>
    );
  }
  const Device = VstDevice ?? DefaultVstDevice;
  return (
    <Suspense fallback={<Caption color="muted">{t("i18n-next59.vst.checking")}</Caption>}>
      <Device trackId={trackId} bridge={vst} />
    </Suspense>
  );
}
