import { useTranslation } from 'react-i18next';
import { pad } from "../params.js";
import { useDrumStore } from "../dr1Store.js";
import { DrumEnvView } from "./DrumEnvView.js";
import { DrumKnob } from "./DrumKnob.js";

export function AmpEnvPanel() {
  const { t } = useTranslation();
  const sel = useDrumStore((s) => s.sel);
  const attackId = pad(sel, 'aenv.att');
  const holdId = pad(sel, 'aenv.hold');
  const decayId = pad(sel, 'aenv.dec');
  const curveId = pad(sel, 'aenv.curve');
  const attack = useDrumStore((s) => s.params[attackId]);
  const hold = useDrumStore((s) => s.params[holdId]);
  const decay = useDrumStore((s) => s.params[decayId]);
  const curve = useDrumStore((s) => s.params[curveId]);

  return (
    <section className="panel dr-edit-panel dr-amp-env">
      <div className="panel-head">
        <h2>{t('i18n-next107.drum.ampEnv.title')}</h2>
        <span className="panel-hint">{t('i18n-next107.drum.ampEnv.note')}</span>
      </div>
      <DrumEnvView
        className="dr-env-view"
        mode="ahd"
        att={attack}
        hold={hold}
        dec={decay}
        curve={curve}
        accent="#e8edf7"
      />
      <div className="knob-row dr-env-knobs">
        <DrumKnob paramId={attackId} size="sm" />
        <DrumKnob paramId={holdId} size="sm" />
        <DrumKnob paramId={decayId} size="sm" />
        <DrumKnob paramId={curveId} size="sm" />
      </div>
    </section>
  );
}
