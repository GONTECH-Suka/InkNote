import { t } from '../../shared/i18n';
import { useState } from 'react';
import type { MaterialCollection } from '../../shared/materials';
import type { MaterialSnapshot } from '../../shared/contracts';
import { ActionMenu } from './ActionMenu';
import { CollectionManager } from './CollectionManager';
import { ConfirmDialog } from './ConfirmDialog';
import { resultValue } from './user-feedback';
import { CollectionMembershipFields } from './CollectionMembershipFields';
import './note-catalog.css';

export function MaterialCollectionControls({ groups, busy, perform, refresh }: {
  groups: MaterialCollection[]; busy: boolean;
  perform(action: () => Promise<void>, reportError: (message: string) => void): Promise<boolean>; refresh(): Promise<void>;
}) {
  const [managing, setManaging] = useState(false), [editing, setEditing] = useState<MaterialCollection | 'new' | null>(null);
  const [removing, setRemoving] = useState<MaterialCollection | null>(null), [name, setName] = useState('');
  const [error, setError] = useState('');
  const create = () => { setError(''); setName(''); setEditing('new'); };
  function save() {
    if (!editing || busy) return;
    setError('');
    void perform(async () => {
      if (editing === 'new') resultValue(await window.inknote.materialCollections.create({ name }));
      else resultValue(await window.inknote.materialCollections.rename({ collectionId: editing.id, name }));
      await refresh(); setEditing(null);
    }, setError);
  }
  return <>
    <ActionMenu label={t('素材集操作')} disabled={busy} items={[{ label: t('新建素材集'), onClick: create }, { label: t('管理素材集'), onClick: () => setManaging(true) }]} />
    {managing && <CollectionManager<MaterialCollection> collections={groups} kind="素材集" busy={busy} onCreate={create} onRename={group => { setError(''); setName(group.name); setEditing(group); }} onRemove={group => { setError(''); setRemoving(group); }} onClose={() => setManaging(false)} />}
    {editing && <ConfirmDialog title={editing === 'new' ? t('新建素材集') : t('重命名素材集')} confirmLabel={editing === 'new' ? t('创建') : t('保存名称')} focusInput tone="primary" busy={busy} error={error} onCancel={() => setEditing(null)} onConfirm={save}>
      <label className="collection-name-field">{t('名称')}<input aria-label={t('素材集名称')} value={name} maxLength={80} disabled={busy} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); save(); } }} /></label></ConfirmDialog>}
    {removing && <ConfirmDialog title={t('删除“{{1}}”？', { 1: removing.name })} confirmLabel={t('删除素材集')} busy={busy} error={error} onCancel={() => setRemoving(null)} onConfirm={() => void perform(async () => {
      resultValue(await window.inknote.materialCollections.remove({ collectionId: removing.id })); await refresh(); setRemoving(null);
    }, setError)}><p>{t('仅删除素材集，')}<strong>{t('图片素材会保留')}</strong></p></ConfirmDialog>}
  </>;
}

export function MaterialMembershipDialog({ materials, groups, busy, error, onClose, onApply }: {
  materials: MaterialSnapshot[]; groups: MaterialCollection[]; busy: boolean; error: string;
  onClose(): void; onApply(changes: { collectionId: string; included: boolean }[]): void;
}) {
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  return <ConfirmDialog className="collection-membership-dialog" title={t('设置素材集')} confirmLabel={t('应用归属')} tone="primary" busy={busy} error={error} onCancel={onClose} onConfirm={() => onApply(Object.entries(changes).map(([collectionId, included]) => ({ collectionId, included })))}>
    <CollectionMembershipFields kind="素材集" caption={materials.length === 1 ? materials[0].name : t('已选择 {{1}} 项素材', { 1: materials.length })} busy={busy} onChange={(id,included) => setChanges(old => ({ ...old, [id]: included }))} choices={groups.map(group => {
      const count = materials.filter(material => material.collectionIds.includes(group.id)).length, touched = changes[group.id] !== undefined;
      const mixed = !touched && count > 0 && count < materials.length;
      return { id: group.id, name: group.name, included: touched ? changes[group.id] : count === materials.length, mixed };
    })}/>
  </ConfirmDialog>;
}
