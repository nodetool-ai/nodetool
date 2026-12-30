import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { patchOptions } from "../patches.js";
import { useDrumStore, useDrumStoreApi } from "../dr1Store.js";
import { PadPatchBrowser } from "./browser/PadPatchBrowser.js";

export function SelBar() {
  const { t } = useTranslation();
  const sel = useDrumStore((s) => s.sel);
  const padName = useDrumStore((s) => s.padNames[sel]);
  const patchValue = useDrumStore((s) => s.patchValue);
  const userPatches = useDrumStore((s) => s.userPatches);
  const stepPatch = useDrumStore((s) => s.stepPatch);
  const savePatch = useDrumStore((s) => s.savePatch);
  const browsing = useDrumStore((s) => s.browser === 'patch');
  const setBrowser = useDrumStore((s) => s.setBrowser);
  const store = useDrumStoreApi();
  const [naming, setNaming] = useState(false);
  const [draft, setDraft] = useState('');
  const cancelled = useRef(false);

  // The drawer belongs to this bar; leaving the edit page closes it.
  useEffect(() => () => {
    if (store.getState().browser === 'patch') store.getState().setBrowser(null);
  }, [store]);

  const currentPatch = patchOptions(userPatches).find((option) => option.value === patchValue)?.name ?? '—';

  const beginSave = () => {
    cancelled.current = false;
    setDraft(currentPatch === '—' ? '' : currentPatch);
    setNaming(true);
  };

  const commitSave = () => {
    setNaming(false);
    if (cancelled.current) return;
    const name = draft.trim().toUpperCase();
    if (!name) return;
    savePatch(name);
  };

  const onNameKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur();
    else if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur(); }
    e.stopPropagation();
  };

  return (
    <div className="dr-selbar">
      <span className="dr-led dr-led-a" aria-hidden="true" />
      <span className="dr-mini-head">PAD {String(sel + 1).padStart(2, '0')}</span>
      <span className="dr-sel-name">{padName}</span>
      <div className="dr-patchbar" aria-label={t('i18n-next48.patch.selection')}>
        <span className="dr-mini-head">{t('i18n-next48.patch.padPatch')}</span>
        <button className="pb-btn" aria-label={t('i18n-next48.patch.previous')} onClick={() => stepPatch(-1)}>◂</button>
        <span className="dr-patchname">{currentPatch}</span>
        <button className="pb-btn" aria-label={t('i18n-next48.patch.next')} onClick={() => stepPatch(1)}>▸</button>
        {naming ? (
          <input
            className="dr-name-input"
            value={draft}
            maxLength={24}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitSave}
            onKeyDown={onNameKeyDown}
            aria-label={t('i18n-next48.patch.name')}
          />
        ) : (
          <>
            <button
              className="pb-btn pb-save pb-browse"
              aria-expanded={browsing}
              onClick={() => setBrowser(browsing ? null : 'patch')}
            >{t('i18n-next48.common.browse')}</button>
            <button className="pb-btn pb-save" onClick={beginSave}>{t('i18n-next48.common.save')}</button>
          </>
        )}
      </div>
      {browsing && <PadPatchBrowser onClose={() => setBrowser(null)} />}
    </div>
  );
}
