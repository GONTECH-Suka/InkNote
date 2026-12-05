import { t } from '../../shared/i18n';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { MaterialCollection } from '../../shared/materials';
import { Icon } from './Icon';
import { SelectValue } from './SelectValue';
import { emptyNoteDates } from './note-dates';
import { materialFilters, type MaterialBrowserView } from './material-browser';
import { errorMessage } from './user-feedback';
import { ErrorPopup } from './ErrorPopup';

export function MaterialFilters({ view, groups, disabled, onApply }: {
  view: MaterialBrowserView; groups: MaterialCollection[]; disabled: boolean;
  onApply(view: MaterialBrowserView, reportError: (message: string) => void): Promise<boolean>;
}) {
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(view), [validation, setValidation] = useState('');
  const [position, setPosition] = useState({ left: 12, top: 100, maxHeight: 500 });
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLFormElement>(null), id = useId();
  const restoreFocus = useRef(false);
  const active = Number(view.scope !== 'all') + Number(view.usage !== 'all') + Number(view.dateRange.preset !== 'all');
  function close(restore = false) { if (disabled) return; restoreFocus.current = restore; setOpen(false); }
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const bounds = trigger.current!.getBoundingClientRect(), row = (trigger.current!.closest('.material-discovery-row') ?? trigger.current!.parentElement!).getBoundingClientRect();
      const width = Math.min(312, window.innerWidth - 24), top = Math.max(12, Math.min(bounds.bottom + 8, window.innerHeight - 220));
      setPosition({ left: Math.max(12, Math.min(row.left, window.innerWidth - width - 12)), top, maxHeight: window.innerHeight - top - 12 });
    };
    place(); window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);
  useEffect(() => {
    if (!open && !disabled && restoreFocus.current) { restoreFocus.current = false; trigger.current?.focus(); }
  }, [open, disabled]);
  useEffect(() => { if (open) panel.current?.querySelector('select')?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!disabled && !panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, disabled]);
  return <div className="material-filter-control" onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) close(); }}>
    <button ref={trigger} type="button" className={`material-filter-trigger${active ? ' is-active' : ''}`} aria-label={t('筛选素材')} aria-description={active ? t('已应用 {{1}} 项筛选条件', { 1: active }) : undefined} title={active ? t('筛选素材（{{1}} 项条件）', { 1: active }) : t('筛选素材')} aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined} disabled={disabled} onClick={() => { if (open) close(); else { setDraft(view); setValidation(''); setOpen(true); } }}>
      <Icon name="filter"/>{active > 0 && <span className="material-filter-count">{active}</span>}
    </button>
    {open && <form ref={panel} id={id} role="dialog" aria-label={t('素材筛选')} className="material-filter-panel" style={position} onKeyDownCapture={event => {
      if (event.key === 'Escape' && (event.target as Element).closest('select')?.matches(':open')) event.stopPropagation();
    }} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    }} onSubmit={event => {
      event.preventDefault(); if (disabled) return;
      try {
        materialFilters(draft); setValidation('');
        void onApply(draft, setValidation).then(ok => { if (ok) { restoreFocus.current = true; setOpen(false); } });
      } catch (cause) { setValidation(errorMessage(cause)); }
    }}>
      <header><h2>{t('筛选素材')}</h2><button type="button" className="material-filter-reset" disabled={disabled} onClick={() => { setDraft({ ...draft, usage: 'all', dateRange: emptyNoteDates }); setValidation(''); }}>{t('重置')}</button></header>
      <div className="material-filter-fields">
      <label className="material-filter-scope">{t('查看范围')}<select aria-label={t('素材查看范围')} value={draft.scope} disabled={disabled} onChange={event => setDraft({ ...draft, scope: event.target.value })}>
        <SelectValue/><option value="all">{t('全部素材')}</option><option value="uncollected">{t('未加入素材集')}</option>{groups.map(group => <option value={group.id} key={group.id}>{group.name}</option>)}
      </select></label>
      <fieldset><legend>{t('使用状态')}</legend><div className="material-status-segments">{([['all', t('全部'), t('全部使用状态')], ['unused', t('未使用'), t('仅未使用素材')], ['used', t('已使用'), t('仅已使用素材')]] as const).map(([usage, label, aria]) =>
        <label key={usage} className={draft.usage === usage ? 'is-selected' : ''}><input type="radio" name={`${id}-usage`} aria-label={aria} checked={draft.usage === usage} disabled={disabled} onChange={() => setDraft({ ...draft, usage })}/><span>{label}</span></label>
      )}</div></fieldset>
      <fieldset><legend>{t('采集日期')}</legend><div className="material-date-options">{([['all', t('不限')], ['today', t('今天')], ['7d', t('最近 7 天')], ['30d', t('最近 30 天')], ['custom', t('自定义')]] as const).map(([preset, label]) =>
        <label key={preset} className={draft.dateRange.preset === preset ? 'is-selected' : ''}><input type="radio" name={`${id}-date`} aria-label={t('采集日期：{{1}}', { 1: label })} checked={draft.dateRange.preset === preset} disabled={disabled} onChange={() => { setDraft({ ...draft, dateRange: { ...draft.dateRange, preset } }); setValidation(''); }}/><span>{label}</span></label>
      )}</div>
        {draft.dateRange.preset === 'custom' && <div className="material-date-inputs"><label>{t('开始')}<input type="date" aria-label={t('采集开始日期')} min="1970-01-01" value={draft.dateRange.from} disabled={disabled} onChange={event => { setDraft({ ...draft, dateRange: { ...draft.dateRange, from: event.target.value } }); setValidation(''); }}/></label><label>{t('结束')}<input type="date" aria-label={t('采集结束日期')} min="1970-01-01" value={draft.dateRange.to} disabled={disabled} onChange={event => { setDraft({ ...draft, dateRange: { ...draft.dateRange, to: event.target.value } }); setValidation(''); }}/></label></div>}
      </fieldset>
      <ErrorPopup message={validation} onDismiss={() => setValidation('')} />
      </div>
      <footer><button type="button" disabled={disabled} onClick={() => close(true)}>{t('取消')}</button><button type="submit" className="primary" disabled={disabled}>{disabled ? t('正在更新…') : t('应用筛选')}</button></footer>
    </form>}
  </div>;
}
