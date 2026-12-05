import { t } from '../../shared/i18n';
import { errorMessage } from './user-feedback';
import { SelectValue } from './SelectValue';
import { useState } from 'react';
import { ActionMenu } from './ActionMenu';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorPopup } from './ErrorPopup';
import { catalogValue,type NoteCatalogController } from './useNoteCatalog';
import './note-catalog.css';
import type { NoteCollection } from '../../shared/note-catalog';
import { CollectionManager } from './CollectionManager';

export function NoteCollectionControls({catalog,busy,onOrganize}:{catalog:NoteCatalogController;busy:boolean;onOrganize():void}){
  const [creating,setCreating]=useState(false),[name,setName]=useState(''),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const [managing,setManaging]=useState(false),[renaming,setRenaming]=useState<NoteCollection|null>(null),[removing,setRemoving]=useState<NoteCollection|null>(null);
  function create(){setRenaming(null);setName('');setError('');setCreating(true);}
  return <>
    <div className="collection-scope-row"><select aria-label={t('笔记查看范围')} value={catalog.scope} disabled={busy} onChange={event=>catalog.setScope(event.target.value)}>
      <SelectValue/><option value="all">{t('全部笔记')}</option><option value="uncollected">{t('未加入笔记集')}</option>{catalog.collections.map(group=><option key={group.id} value={group.id}>{group.name}</option>)}
    </select><span className="sidebar-note-count">{catalog.notes.length}{catalog.cursor?'+':''}</span>
      <ActionMenu label={t('笔记集操作')} disabled={busy} items={[{label:t('新建笔记集'),onClick:create},{label:t('管理笔记集'),onClick:()=>setManaging(true)},{label:t('批量整理'),onClick:onOrganize}]}/></div>
    {(catalog.query||catalog.dateLabel)&&<div className="catalog-filter-summary" role="status"><span>{[catalog.query&&t('搜索：{{1}}', { 1: catalog.query }),catalog.dateLabel].filter(Boolean).join(' · ')}</span><button disabled={busy} onClick={catalog.clearFilters}>{t('清空筛选')}</button></div>}
    <ErrorPopup message={catalog.error} />
    {managing&&<CollectionManager collections={catalog.collections} busy={saving} onCreate={create} onRename={group=>{setRenaming(group);setName(group.name);setError('');setCreating(true);}} onRemove={group=>{setRemoving(group);setError('');}} onClose={()=>setManaging(false)}/>}
    {removing&&<ConfirmDialog title={t('删除“{{1}}”？', { 1: removing.name })} confirmLabel={t('删除笔记集')} busy={saving} error={error} onCancel={()=>setRemoving(null)} onConfirm={()=>{
      if(saving)return;setSaving(true);setError('');void(async()=>{catalogValue(await window.inknote.collections.remove({collectionId:removing.id}));if(catalog.scope===removing.id)catalog.setScope('all');await catalog.refresh();setRemoving(null);})().catch(cause=>setError(errorMessage(cause, t('笔记操作未能完成，请稍后重试')))).finally(()=>setSaving(false));
    }}><p>{t('仅删除这个笔记集，')}<strong>{t('笔记会保留')}</strong></p></ConfirmDialog>}
    {creating&&<ConfirmDialog focusInput title={renaming?t('重命名笔记集'):t('新建笔记集')} confirmLabel={renaming?t('保存名称'):t('创建')} tone="primary" busy={saving} error={error} onCancel={()=>setCreating(false)} onConfirm={()=>{
      if(saving)return;setSaving(true);setError('');void(async()=>{if(renaming)catalogValue(await window.inknote.collections.rename({collectionId:renaming.id,name}));else catalogValue(await window.inknote.collections.create({name}));await catalog.refresh();setCreating(false);})().catch(cause=>setError(errorMessage(cause, t('笔记操作未能完成，请稍后重试')))).finally(()=>setSaving(false));
    }}><label className="collection-name-field">{t('名称')}<input aria-label={t('笔记集名称')} autoFocus value={name} maxLength={80} onChange={event=>setName(event.target.value)}/></label></ConfirmDialog>}
  </>;
}
