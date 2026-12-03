import { errorMessage } from './user-feedback';
import { SelectValue } from './SelectValue';
import { useState } from 'react';
import { ActionMenu } from './ActionMenu';
import { ConfirmDialog } from './ConfirmDialog';
import { catalogValue,type NoteCatalogController } from './useNoteCatalog';
import './note-catalog.css';
import type { NoteCollection } from '../../shared/note-catalog';
import { CollectionManager } from './CollectionManager';

export function NoteCollectionControls({catalog,busy,onOrganize}:{catalog:NoteCatalogController;busy:boolean;onOrganize():void}){
  const [creating,setCreating]=useState(false),[name,setName]=useState(''),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const [managing,setManaging]=useState(false),[renaming,setRenaming]=useState<NoteCollection|null>(null),[removing,setRemoving]=useState<NoteCollection|null>(null);
  function create(){setRenaming(null);setName('');setError('');setCreating(true);}
  return <>
    <div className="collection-scope-row"><select aria-label="笔记查看范围" value={catalog.scope} disabled={busy} onChange={event=>catalog.setScope(event.target.value)}>
      <SelectValue/><option value="all">全部笔记</option><option value="uncollected">未加入笔记集</option>{catalog.collections.map(group=><option key={group.id} value={group.id}>{group.name}</option>)}
    </select><span className="sidebar-note-count">{catalog.notes.length}{catalog.cursor?'+':''}</span>
      <ActionMenu label="笔记集操作" disabled={busy} items={[{label:'新建笔记集',onClick:create},{label:'管理笔记集',onClick:()=>setManaging(true)},{label:'批量整理',onClick:onOrganize}]}/></div>
    {(catalog.query||catalog.dateLabel)&&<div className="catalog-filter-summary" role="status"><span>{[catalog.query&&`搜索：${catalog.query}`,catalog.dateLabel].filter(Boolean).join(' · ')}</span><button disabled={busy} onClick={catalog.clearFilters}>清空筛选</button></div>}
    {catalog.error&&<p className="catalog-error" role="alert">{catalog.error}</p>}
    {managing&&<CollectionManager collections={catalog.collections} busy={saving} onCreate={create} onRename={group=>{setRenaming(group);setName(group.name);setError('');setCreating(true);}} onRemove={group=>{setRemoving(group);setError('');}} onClose={()=>setManaging(false)}/>}
    {removing&&<ConfirmDialog title={`删除“${removing.name}”？`} confirmLabel="删除笔记集" busy={saving} error={error} onCancel={()=>setRemoving(null)} onConfirm={()=>{
      if(saving)return;setSaving(true);setError('');void(async()=>{catalogValue(await window.inknote.collections.remove({collectionId:removing.id}));if(catalog.scope===removing.id)catalog.setScope('all');await catalog.refresh();setRemoving(null);})().catch(cause=>setError(errorMessage(cause, '笔记操作未能完成，请稍后重试。'))).finally(()=>setSaving(false));
    }}><p>仅删除这个笔记集，<strong>笔记会保留</strong>。</p></ConfirmDialog>}
    {creating&&<ConfirmDialog focusInput title={renaming?'重命名笔记集':'新建笔记集'} confirmLabel={renaming?'保存名称':'创建'} tone="primary" busy={saving} error={error} onCancel={()=>setCreating(false)} onConfirm={()=>{
      if(saving)return;setSaving(true);setError('');void(async()=>{if(renaming)catalogValue(await window.inknote.collections.rename({collectionId:renaming.id,name}));else catalogValue(await window.inknote.collections.create({name}));await catalog.refresh();setCreating(false);})().catch(cause=>setError(errorMessage(cause, '笔记操作未能完成，请稍后重试。'))).finally(()=>setSaving(false));
    }}><label className="collection-name-field">名称<input aria-label="笔记集名称" autoFocus value={name} maxLength={80} onChange={event=>setName(event.target.value)}/></label></ConfirmDialog>}
  </>;
}
