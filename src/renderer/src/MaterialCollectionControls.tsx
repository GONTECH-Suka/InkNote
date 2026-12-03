import { useState } from 'react';
import type { MaterialCollection } from '../../shared/materials';
import type { MaterialSnapshot } from '../../shared/contracts';
import { ActionMenu } from './ActionMenu';
import { CollectionManager } from './CollectionManager';
import { ConfirmDialog } from './ConfirmDialog';
import { resultValue } from './user-feedback';
import { CollectionMembershipFields } from './CollectionMembershipFields';
import './note-catalog.css';

export function MaterialCollectionControls({ groups, busy, error, perform, refresh }: {
  groups: MaterialCollection[]; busy: boolean; error: string;
  perform(action: () => Promise<void>): Promise<boolean>; refresh(): Promise<void>;
}) {
  const [managing, setManaging] = useState(false), [editing, setEditing] = useState<MaterialCollection | 'new' | null>(null);
  const [removing, setRemoving] = useState<MaterialCollection | null>(null), [name, setName] = useState('');
  const create = () => { setName(''); setEditing('new'); };
  function save() {
    if (!editing || busy) return;
    void perform(async () => {
      if (editing === 'new') resultValue(await window.inknote.materialCollections.create({ name }));
      else resultValue(await window.inknote.materialCollections.rename({ collectionId: editing.id, name }));
      await refresh(); setEditing(null);
    });
  }
  return <>
    <ActionMenu label="素材集操作" disabled={busy} items={[{ label: '新建素材集', onClick: create }, { label: '管理素材集', onClick: () => setManaging(true) }]} />
    {managing && <CollectionManager<MaterialCollection> collections={groups} kind="素材集" busy={busy} onCreate={create} onRename={group => { setName(group.name); setEditing(group); }} onRemove={setRemoving} onClose={() => setManaging(false)} />}
    {editing && <ConfirmDialog title={editing === 'new' ? '新建素材集' : '重命名素材集'} confirmLabel={editing === 'new' ? '创建' : '保存名称'} focusInput tone="primary" busy={busy} error={error} onCancel={() => setEditing(null)} onConfirm={save}>
      <label className="collection-name-field">名称<input aria-label="素材集名称" value={name} maxLength={80} disabled={busy} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); save(); } }} /></label></ConfirmDialog>}
    {removing && <ConfirmDialog title={`删除“${removing.name}”？`} confirmLabel="删除素材集" busy={busy} error={error} onCancel={() => setRemoving(null)} onConfirm={() => void perform(async () => {
      resultValue(await window.inknote.materialCollections.remove({ collectionId: removing.id })); await refresh(); setRemoving(null);
    })}><p>仅删除素材集，<strong>图片素材会保留</strong>。</p></ConfirmDialog>}
  </>;
}

export function MaterialMembershipDialog({ materials, groups, busy, error, onClose, onApply }: {
  materials: MaterialSnapshot[]; groups: MaterialCollection[]; busy: boolean; error: string;
  onClose(): void; onApply(changes: { collectionId: string; included: boolean }[]): void;
}) {
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  return <ConfirmDialog className="collection-membership-dialog" title="设置素材集" confirmLabel="应用归属" tone="primary" busy={busy} error={error} onCancel={onClose} onConfirm={() => onApply(Object.entries(changes).map(([collectionId, included]) => ({ collectionId, included })))}>
    <CollectionMembershipFields kind="素材集" caption={materials.length === 1 ? materials[0].name : `已选择 ${materials.length} 项素材`} busy={busy} onChange={(id,included) => setChanges(old => ({ ...old, [id]: included }))} choices={groups.map(group => {
      const count = materials.filter(material => material.collectionIds.includes(group.id)).length, touched = changes[group.id] !== undefined;
      const mixed = !touched && count > 0 && count < materials.length;
      return { id: group.id, name: group.name, included: touched ? changes[group.id] : count === materials.length, mixed };
    })}/>
  </ConfirmDialog>;
}
