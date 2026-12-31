import { useTranslation } from 'react-i18next';
import { WavetableView } from "../../components/displays/WavetableView.js";
import { bl1Tables } from "../../../devices/bl1Tables.js";
import { useBassStore } from "../bassStoreContext.js";
import { BassKnob } from "./BassKnob.js";
import { BassPosSlider } from "./BassPosSlider.js";
import { BassStepper } from "./BassStepper.js";

export function OscSection() {
  const { t } = useTranslation();
  const tableValue = useBassStore((s) => s.params['osc.table']);
  const pos = useBassStore((s) => s.params['osc.pos']);
  const modPos = useBassStore((s) => s.vizPos);
  const table = bl1Tables()[tableValue | 0] ?? null;

  return (
    <section className="panel bl-osc-section" data-accent="a">
      <div className="panel-head">
        <h2>{t('i18n-next98.oscillator.title')}</h2>
        <div className="bl-osc-stepper">
          <BassStepper paramId="osc.table" accent="a" />
        </div>
      </div>
      <div className="bl-osc-body">
        <WavetableView
          className="bl-wavetable-view"
          table={table}
          pos={pos}
          modPos={modPos}
          accent="#4dff9e"
        />
        <BassPosSlider paramId="osc.pos" accent="a" />
        <div className="knob-row bl-osc-knobs">
          <BassKnob paramId="osc.tune" size="sm" accent="a" />
          <BassKnob paramId="osc.fine" size="sm" accent="a" />
          <BassKnob paramId="osc.unison" size="sm" accent="a" />
          <BassKnob paramId="osc.detune" size="sm" accent="a" />
          <BassKnob paramId="osc.spread" size="sm" accent="a" />
          <BassKnob paramId="osc.level" size="md" accent="a" />
        </div>
      </div>
    </section>
  );
}

export function SubSection() {
  const { t } = useTranslation();
  return (
    <section className="panel bl-sub-section" data-accent="n">
      <div className="panel-head">
        <h2>{t('i18n-next98.sub.title')}</h2>
      </div>
      <div className="bl-sub-body">
        <div className="bl-sub-steppers">
          <div className="bl-sub-row">
            <span className="bl-sub-label">{t('i18n-next98.sub.shape')}</span>
            <BassStepper paramId="sub.shape" accent="n" />
          </div>
          <div className="bl-sub-row">
            <span className="bl-sub-label">{t('i18n-next98.sub.octave')}</span>
            <BassStepper paramId="sub.oct" accent="n" />
          </div>
        </div>
        <div className="bl-sub-knob">
          <BassKnob paramId="sub.level" size="md" accent="n" />
        </div>
      </div>
    </section>
  );
}
