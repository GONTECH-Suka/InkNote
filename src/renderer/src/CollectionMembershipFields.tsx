import { t } from '../../shared/i18n';
import { Icon } from './Icon';
import { useEffect, useRef, useState } from 'react';
import { CollectionSearch } from './CollectionSearch';
import './note-catalog.css';

export function CollectionMembershipFields({ kind, caption, choices, busy, onChange }: {
  kind: '笔记集' | '素材集'; caption: string;
  choices: { id: string; name: string; included: boolean; mixed: boolean }[];
  busy: boolean; onChange(id: string, included: boolean): void;
}) {
  const [query,setQuery]=useState(''),list=useRef<HTMLDivElement>(null);
  const matches=choices.filter(choice=>choice.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  useEffect(()=>{if(list.current)list.current.scrollTop=0;},[query]);
  return <div className="collection-membership-fields">
    <div className="collection-selection-summary"><Icon name={kind === '笔记集' ? 'notes' : 'image'}/><p className="collection-selection-caption">{caption}</p></div>
    <fieldset className="collection-membership-choices"><legend>{kind}</legend>
      {choices.length>6&&<CollectionSearch kind={kind} query={query} onQuery={setQuery} busy={busy}/>}
      <div className="collection-membership-list" ref={list} tabIndex={0} aria-label={t('{{1}}选择列表', { 1: t(kind) })}>{matches.map(choice => <label className={`collection-membership-row${choice.included ? ' is-included' : ''}${choice.mixed ? ' is-mixed' : ''}`} key={choice.id}>
        <input type="checkbox" aria-label={t('归属{{1}}：{{2}}', { 1: t(kind), 2: choice.name })} ref={node => { if (node) node.indeterminate = choice.mixed; }} checked={choice.included} disabled={busy} onChange={event => onChange(choice.id, event.target.checked)}/>
        <span>{choice.name}</span>{choice.mixed && <small>{t('部分已加入')}</small>}
      </label>)}{!matches.length && <p className="collection-membership-empty">{choices.length?t('没有匹配的分组，请换个关键词'):t('先创建一个{{1}}，再整理归属', { 1: t(kind) })}</p>}</div>
    </fieldset>
  </div>;
}
