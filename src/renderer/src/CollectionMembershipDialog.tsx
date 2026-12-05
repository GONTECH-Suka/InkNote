import { t } from '../../shared/i18n';
import { errorMessage } from './user-feedback';
import { useState } from 'react';
import type { NoteSummary } from '../../shared/contracts';
import type { NoteCollection } from '../../shared/note-catalog';
import { ConfirmDialog } from './ConfirmDialog';
import { catalogValue } from './useNoteCatalog';
import { CollectionMembershipFields } from './CollectionMembershipFields';

export function CollectionMembershipDialog({notes,collections,onClose,onSaved}:{notes:NoteSummary[];collections:NoteCollection[];onClose():void;onSaved():Promise<void>}){
  const [changes,setChanges]=useState<Record<string,boolean>>({}),[busy,setBusy]=useState(false),[error,setError]=useState('');
  return <ConfirmDialog className="collection-membership-dialog" title={t('设置笔记集')} confirmLabel={t('应用归属')} tone="primary" busy={busy} error={error} onCancel={onClose} onConfirm={()=>{
    if(busy)return;setBusy(true);setError('');void(async()=>{
      const edits=Object.entries(changes).map(([collectionId,included])=>({collectionId,included}));
      if(edits.length)catalogValue(await window.inknote.collections.updateMemberships({noteIds:notes.map(n=>n.id),changes:edits}));
      await onSaved();onClose();
    })().catch(cause=>setError(errorMessage(cause, t('笔记操作未能完成，请稍后重试')))).finally(()=>setBusy(false));
  }}><CollectionMembershipFields kind="笔记集" caption={notes.length===1?notes[0].title:t('已选择 {{1}} 篇笔记', { 1: notes.length })} busy={busy} onChange={(id,included)=>setChanges(old=>({...old,[id]:included}))} choices={collections.map(group=>{
      const count=notes.filter(note=>note.collectionIds?.includes(group.id)).length,changed=changes[group.id]!==undefined;
      const checked=changed?changes[group.id]:count===notes.length,mixed=!changed&&count>0&&count<notes.length;
      return {id:group.id,name:group.name,included:checked,mixed};
    })}/>
  </ConfirmDialog>;
}
