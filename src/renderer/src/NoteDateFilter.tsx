import { t } from '../../shared/i18n';
import { errorMessage } from './user-feedback';
import { SelectValue } from './SelectValue';
import { useEffect,useId,useRef,useState } from 'react';
import { Icon } from './Icon';
import { ErrorPopup } from './ErrorPopup';
import type { NoteCatalogController } from './useNoteCatalog';
import type { NoteDateRange } from './note-dates';

export function NoteDateFilter({catalog,disabled,kind='修改'}:{catalog:Pick<NoteCatalogController,'dateRange'|'dateLabel'|'setDateRange'>;disabled:boolean;kind?:'修改'|'采集'}){
  const [open,setOpen]=useState(false),[draft,setDraft]=useState(catalog.dateRange),[error,setError]=useState('');
  const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),id=useId();
  useEffect(()=>{
    if(!open)return;root.current?.querySelector('select')?.focus();
    const dismiss=(event:MouseEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false);};
    document.addEventListener('mousedown',dismiss);return()=>document.removeEventListener('mousedown',dismiss);
  },[open]);
  return <div className="note-date-filter" ref={root} onKeyDown={event=>{if(open&&event.key==='Escape'){
    if((event.target as HTMLElement).closest('select')?.matches(':open'))return;
    event.stopPropagation();setOpen(false);trigger.current?.focus();
  }}}>
    <button ref={trigger} className={`sidebar-icon-button${catalog.dateLabel?' is-active':''}`} disabled={disabled} aria-label={t('按{{1}}日期筛选', { 1: t(kind) })} title={t('按{{1}}日期筛选', { 1: t(kind) })} aria-expanded={open} aria-controls={open?id:undefined} onClick={()=>{setDraft(catalog.dateRange);setError('');setOpen(!open);}}><Icon name="filter"/></button>
    {open&&<form className="note-date-popover" aria-label={t('{{1}}日期筛选', { 1: t(kind) })} id={id} onSubmit={event=>{event.preventDefault();try{catalog.setDateRange(draft);setOpen(false);trigger.current?.focus();}catch(cause){setError(errorMessage(cause, t('笔记操作未能完成，请稍后重试')));}}}>
      <label>{kind==='修改'?t('最后修改日期'):t('采集日期')}<select aria-label={t('{{1}}日期范围', { 1: t(kind) })} value={draft.preset} onChange={event=>{setError('');setDraft({...draft,preset:event.target.value as NoteDateRange['preset']});}}>
        <SelectValue/><option value="all">{t('不限日期')}</option><option value="today">{t('今天')}</option><option value="7d">{t('最近 7 天')}</option><option value="30d">{t('最近 30 天')}</option><option value="custom">{t('自定义范围')}</option>
      </select></label>
      {draft.preset==='custom'&&<><label>{t('开始日期')}<input type="date" aria-label={t('{{1}}开始日期', { 1: t(kind) })} min="1970-01-01" value={draft.from} onChange={event=>{setError('');setDraft({...draft,from:event.target.value});}}/></label>
        <label>{t('结束日期')}<input type="date" aria-label={t('{{1}}结束日期', { 1: t(kind) })} min="1970-01-01" value={draft.to} onChange={event=>{setError('');setDraft({...draft,to:event.target.value});}}/></label></>}
      <ErrorPopup message={error} onDismiss={()=>setError('')} />
      <div className="actions"><button type="button" onClick={()=>setOpen(false)}>{t('取消')}</button><button type="submit" className="primary">{t('应用日期筛选')}</button></div>
    </form>}
  </div>;
}
