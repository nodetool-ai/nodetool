import { useTranslation } from 'react-i18next';
import { pad } from "../params.js";
import { useDrumStore } from "../dr1Store.js";
import { DrumKnob } from "./DrumKnob.js";
import { DrumStepper } from "./DrumStepper.js";

export function PadStrip() {
  const { t } = useTranslation();
  const sel = useDrumStore((s) => s.sel);

  return (
    <section className="panel dr-padstrip" data-accent="a">
      <div className="panel-head">
        <h2>{t('i18n-next107.drum.pad.title')}</h2>
        <div className="padstrip-steppers">
          <DrumStepper paramId={pad(sel, 'choke')} label="CHOKE" />
        </div>
      </div>
      <div className="knob-row padstrip-knobs">
        <DrumKnob paramId={pad(sel, 'lvl')} size="sm" />
        <DrumKnob paramId={pad(sel, 'pan')} size="sm" />
        <DrumKnob paramId={pad(sel, 'v2l')} size="sm" />
        <DrumKnob paramId={pad(sel, 'v2m')} size="sm" />
      </div>
    </section>
  );
}
