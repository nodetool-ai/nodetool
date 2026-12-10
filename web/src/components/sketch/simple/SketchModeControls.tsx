/**
 * The Simple / Expert switch of the sketch editor's document bar. Where the
 * bar already shows View/Edit (an image tab) the choice sits in ⋮ instead.
 */

import { memo } from "react";
import { useTranslation } from "react-i18next";

import { ModeSwitch } from "../../ui_primitives";
import type { SketchEditorMode } from "../../../stores/sketch/SketchEditorMode";

export interface SketchModeSwitchProps {
  mode: SketchEditorMode;
  onChange: (mode: SketchEditorMode) => void;
}

export const SketchModeSwitch = memo(function SketchModeSwitch({
  mode,
  onChange
}: SketchModeSwitchProps) {
  const { t } = useTranslation();
  return (
    <ModeSwitch
      className="sketch-mode-switch"
      ariaLabel={t("i18n-next4.sketch.simple.modeLabel")}
      value={mode}
      onChange={onChange}
      options={[
        { value: "simple", label: t("i18n-next4.sketch.simple.simple") },
        { value: "expert", label: t("i18n-next4.sketch.simple.expert") }
      ]}
    />
  );
});
