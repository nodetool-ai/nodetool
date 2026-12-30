import { useTranslation } from 'react-i18next';
import { WavetableView } from "../../components/displays/WavetableView.js";
import { pad } from "../params.js";
import { useDrumStore } from "../dr1Store.js";
import { DrumKnob } from "./DrumKnob.js";
import { DrumStepper } from "./DrumStepper.js";
import { PosSlider } from "./PosSlider.js";

interface OscSectionProps {
  osc: 'oscA' | 'oscB';
}

export function OscSection({ osc }: OscSectionProps) {
  const { t } = useTranslation();
  const sel = useDrumStore((s) => s.sel);
  const tableId = pad(sel, `${osc}.table`);
  const posId = pad(sel, `${osc}.pos`);
  const tableValue = useDrumStore((s) => s.params[tableId]);
  const pos = useDrumStore((s) => s.params[posId]);
  const modPos = useDrumStore((s) => osc === 'oscA' ? s.modPosA : s.modPosB);
  const accentKey = osc === 'oscA' ? 'a' : 'b';
  const accent = osc === 'oscA' ? '#4de8ff' : '#ffa14d';
  const table = useDrumStore((s) => s.assets?.tables[tableValue | 0] ?? null);

  return (
    <section className="panel dr-osc-section" data-accent={accentKey}>
      <div className="panel-head">
        <span className={`dr-led dr-led-${accentKey}`} aria-hidden="true" />
        <h2>{t('i18n-next107.drum.oscillator.title')} {osc === 'oscA' ? 'A' : 'B'}</h2>
        <div className="dr-osc-stepper">
          <DrumStepper paramId={tableId} accent={accentKey} />
        </div>
      </div>
      <div className="dr-osc-body">
        <WavetableView
          className="dr-wavetable-view"
          table={table}
          pos={pos}
          modPos={modPos}
          accent={accent}
        />
        <PosSlider paramId={posId} accent={accentKey} />
        <div className="knob-row dr-osc-knobs">
          <DrumKnob paramId={pad(sel, `${osc}.tune`)} size="sm" accent={accentKey} />
          <DrumKnob paramId={pad(sel, `${osc}.fine`)} size="sm" accent={accentKey} />
          <DrumKnob paramId={pad(sel, `${osc}.phase`)} size="sm" accent={accentKey} />
          <DrumKnob paramId={pad(sel, `${osc}.unison`)} size="sm" accent={accentKey} />
          <DrumKnob paramId={pad(sel, `${osc}.detune`)} size="sm" accent={accentKey} />
          <DrumKnob paramId={pad(sel, `${osc}.level`)} size="md" accent={accentKey} />
        </div>
      </div>
    </section>
  );
}
