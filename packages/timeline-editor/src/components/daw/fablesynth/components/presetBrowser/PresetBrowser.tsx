// WT-1 preset browser: the shared shell with a WT-1 adapter. Rows load
// FACTORY / USER presets; the audition plays a short phrase for the preset's
// role through the track's device.

import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { PresetBrowserShell, type PresetBrowserAdapter } from "./PresetBrowserShell.js";
import { PresetGlyph } from "./PresetGlyph.js";
import { useStore, useStoreApi, type SoundSnapshot, type Wt1StoreApi } from "../../store.js";
import { FILTER_TYPES, TABLE_NAMES, fmtHz, fmtPct, fmtSec } from "../../params.js";
import { browserEntries, glyphData, varyParams, PHRASE_ROOT, PHRASES, type BrowserEntry } from "../../presetBrowser.js";
import { PRESET_CHARACTERS, PRESET_ROLES } from "../../presetTags.js";

type WtSnapshot = SoundSnapshot & { value: string };

// Plays a role's phrase through the device; a new phrase cancels the last one.
function usePhrase(api: Wt1StoreApi) {
  const timers = useRef<number[]>([]);
  const held = useRef(new Set<number>());
  const stop = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    held.current.forEach((n) => api.getState().engine.noteOff(n));
    held.current.clear();
  };
  const play = (item: BrowserEntry | null) => {
    stop();
    const { powered, params, engine } = api.getState();
    if (!powered) return;
    const beat = 60 / (params['seq.bpm'] || 120) * 1000;
    for (const [semi, start, len] of PHRASES[item?.role ?? 'lead']) {
      const n = PHRASE_ROOT + semi;
      timers.current.push(window.setTimeout(() => { engine.noteOn(n, 0.8); held.current.add(n); }, 30 + start * beat));
      timers.current.push(window.setTimeout(() => { engine.noteOff(n); held.current.delete(n); }, 30 + (start + len) * beat));
    }
  };
  return { play, stop };
}

export function PresetBrowser({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const api = useStoreApi();
  const userPresets = useStore((s) => s.userPresets);
  const presetValue = useStore((s) => s.presetValue);
  const params = useStore((s) => s.params);
  const powered = useStore((s) => s.powered);
  const tables = useStore((s) => s.tables);
  const { loadPresetByValue, captureSound, restoreSound, applyVariant } = api.getState();

  const items = useMemo(() => browserEntries(userPresets), [userPresets]);
  const glyphs = useMemo(() => new Map(items.map((e) => [e.value, glyphData(e.params)])), [items]);
  const live = useMemo(() => glyphData(params), [params]);
  const phrase = usePhrase(api);

  const adapter: PresetBrowserAdapter<BrowserEntry, WtSnapshot> = {
    title: t('i18n-next116.fableSynth.presetBrowser.title'),
    glyphLegend: 'wave · filter · env · lfo',
    favoritesKey: 'fablesynth.presetFavorites',
    roles: PRESET_ROLES,
    characters: PRESET_CHARACTERS,
    items,
    value: presetValue,
    load: (e) => loadPresetByValue(e.value),
    capture: () => {
      const s = captureSound();
      return { ...s, value: s.presetValue };
    },
    restore: (s) => restoreSound(s),
    vary: (e) => applyVariant(varyParams(e.params)),
    audition: (e) => phrase.play(e),
    stopAudition: phrase.stop,
    auditionHint: (on) => !powered ? t('i18n-next24.presetBrowser.trackDeviceStarting')
      : on ? t('i18n-next24.presetBrowser.auditionPhraseOnSelect') : t('i18n-next24.presetBrowser.playKeysToHear'),
    renderGlyph: (e, color) => <PresetGlyph className="pbr-glyph" data={glyphs.get(e.value)!} tables={tables} color={color} />,
    renderDetail: (color) => (
      <>
        <PresetGlyph className="pbr-big" data={live} tables={tables} color={color} fill />
        <div className="pbr-legend"><span>{t('i18n-next24.presetBrowser.wave')}</span><span>{t('i18n-next24.presetBrowser.filter')}</span><span>ENV</span><span>LFO</span></div>
        <dl className="pbr-kv">
          <dt>{t('i18n-next24.presetBrowser.wave')}</dt><dd>{TABLE_NAMES[live.table] ?? 'USER'} · {fmtPct(live.pos)}</dd>
          <dt>{t('i18n-next24.presetBrowser.filter')}</dt><dd>{live.filterType < 0 ? t('i18n-next24.presetBrowser.off') : `${FILTER_TYPES[live.filterType]} · ${fmtHz(live.cutoff)}`}</dd>
          <dt>{t('i18n-next24.presetBrowser.resonance')}</dt><dd>{fmtPct(live.res)}</dd>
          <dt>A / D / R</dt><dd>{fmtSec(live.env[0])} / {fmtSec(live.env[1])} / {fmtSec(live.env[3])}</dd>
          <dt>{t('i18n-next24.presetBrowser.sustain')}</dt><dd>{fmtPct(live.env[2])}</dd>
          <dt>{t('i18n-next24.presetBrowser.lfoDepth')}</dt><dd>{live.lfoDepth ? fmtPct(live.lfoDepth) : t('i18n-next24.presetBrowser.off')}</dd>
        </dl>
      </>
    ),
  };
  return <PresetBrowserShell adapter={adapter} onClose={onClose} />;
}
