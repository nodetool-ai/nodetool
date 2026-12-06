/**
 * The Simple / Expert switch, shown where the timeline has no View/Edit
 * switch (the Studio page). In a workspace tab the choice sits in ⋮.
 */

import { memo } from "react";
import { useTranslation } from "react-i18next";

import { ModeSwitch } from "../ui_primitives";
import type { TimelineEditorMode } from "../../stores/timeline/TimelineEditorMode";

export interface TimelineModeSwitchProps {
  mode: TimelineEditorMode;
  onChange: (mode: TimelineEditorMode) => void;
}

export const TimelineModeSwitch = memo(function TimelineModeSwitch({
  mode,
  onChange
}: TimelineModeSwitchProps) {
  const { t } = useTranslation();
  return (
    <ModeSwitch
      className="timeline-mode-switch"
      ariaLabel={t("timelineSimpleMode.modeLabel")}
      value={mode}
      onChange={onChange}
      options={[
        { value: "simple", label: t("timelineSimpleMode.simple") },
        { value: "expert", label: t("timelineSimpleMode.expert") }
      ]}
    />
  );
});
