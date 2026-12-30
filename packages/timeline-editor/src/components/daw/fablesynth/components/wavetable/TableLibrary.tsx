import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { factoryTables } from "../../store.js";
import { TableThumb } from "./TableThumb.js";
import type { UserTable } from "../../engine/usertables.js";

// id scheme: 'f<i>' factory, 'u<i>' user — matches the osc .table selector space.
export function TableLibrary({
  userTables, selectedId, accent,
  onSelectFactory, onSelectUser, onNew,
  onRename, onDuplicateUser, onDuplicateFactory, onDelete,
}: {
  userTables: UserTable[];
  selectedId: string | null;
  accent: string;
  onSelectFactory: (i: number) => void;
  onSelectUser: (i: number) => void;
  onNew: () => void;
  onRename: (i: number, name: string) => void;
  onDuplicateUser: (i: number) => void;
  onDuplicateFactory: (i: number) => void;
  onDelete: (i: number) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [renameIdx, setRenameIdx] = useState<number | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const factory = factoryTables();
  const q = query.trim().toUpperCase();
  const matches = (name: string) => !q || name.toUpperCase().includes(q);

  const commitRename = () => {
    if (renameIdx !== null) onRename(renameIdx, renameVal);
    setRenameIdx(null);
  };

  return (
    <aside className="wte-lib">
      <div className="wte-lib-head">
        <span className="wte-lib-title">{t('i18n-next24.wavetable.library')}</span>
        <span className="wte-lib-count">{t('i18n-next24.wavetable.tableCount', { count: factory.length + userTables.length })}</span>
        <button className="wte-new" onClick={onNew}>＋ {t('i18n-next24.wavetable.new')}</button>
      </div>
      <div className="wte-search">
        <input placeholder={t('i18n-next24.wavetable.searchTables')} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="wte-lib-scroll">
        <div className="wte-lib-section">{t('i18n-next24.wavetable.factory')}</div>
        {factory.map((table, i) => matches(table.name) && (
          <div key={'f' + i}
               className={'wte-lib-row' + (selectedId === 'f' + i ? ' on' : '')}
               onClick={() => onSelectFactory(i)}>
            <TableThumb table={table} accent={accent} selected={selectedId === 'f' + i} />
            <div className="wte-lib-info">
              <div className="wte-lib-name">{table.name}</div>
              <div className="wte-lib-sub">{table.frames}f · {t('i18n-next24.wavetable.factory')}</div>
            </div>
            <button title={t('i18n-next24.wavetable.duplicate')} className="wte-lib-btn"
                    onClick={(e) => { e.stopPropagation(); onDuplicateFactory(i); }}>⎘</button>
          </div>
        ))}
        <div className="wte-lib-section">{t('i18n-next24.wavetable.user')}</div>
        {userTables.map((table, i) => matches(table.name) && (
          <div key={'u' + i}
               className={'wte-lib-row' + (selectedId === 'u' + i ? ' on' : '')}
               onClick={() => onSelectUser(i)}>
            <TableThumb table={table.table} accent={accent} selected={selectedId === 'u' + i} />
            <div className="wte-lib-info">
              {renameIdx === i ? (
                <input autoFocus className="wte-rename" value={renameVal}
                       onClick={(e) => e.stopPropagation()}
                       onChange={(e) => setRenameVal(e.target.value)}
                       onBlur={commitRename}
                       onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setRenameIdx(null); }} />
              ) : (
                <>
                  <div className="wte-lib-name">{table.name}</div>
                  <div className="wte-lib-sub">{table.frames}f</div>
                </>
              )}
            </div>
            <div className="wte-lib-actions">
              <button title={t('i18n-next24.wavetable.rename')} className="wte-lib-btn"
                      onClick={(e) => { e.stopPropagation(); setRenameIdx(i); setRenameVal(table.name); }}>✎</button>
              <button title={t('i18n-next24.wavetable.duplicate')} className="wte-lib-btn"
                      onClick={(e) => { e.stopPropagation(); onDuplicateUser(i); }}>⎘</button>
              <button title={t('i18n-next24.wavetable.delete')} className="wte-lib-btn wte-lib-del"
                      onClick={(e) => { e.stopPropagation(); onDelete(i); }}>✕</button>
            </div>
          </div>
        ))}
      </div>
    </aside>
  );
}
