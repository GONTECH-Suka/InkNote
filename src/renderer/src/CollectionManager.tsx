import { useEffect,useRef,useState } from 'react';
import { IconButton } from './Icon';
import { CollectionSearch } from './CollectionSearch';

export function CollectionManager<T extends {id:string;name:string;noteCount?:number;materialCount?:number}>({collections,busy,onCreate,onRename,onRemove,onClose,kind='笔记集'}:{collections:T[];busy:boolean;onCreate():void;onRename(group:T):void;onRemove(group:T):void;onClose():void;kind?:'笔记集'|'素材集'}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [query,setQuery]=useState(''),list=useRef<HTMLDivElement>(null);
  const matches=collections.filter(group=>group.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  useEffect(()=>{if(list.current)list.current.scrollTop=0;},[query]);
  useEffect(()=>{const node=dialog.current!;if(typeof node.showModal==='function')node.showModal();else node.setAttribute('open','');},[]);
  return <dialog ref={dialog} className="collection-manager" aria-label={`管理${kind}`} onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <header><h2>管理{kind}</h2><button disabled={busy} onClick={onCreate}>新建{kind}</button></header>
    {(collections.length>6||query)&&<CollectionSearch kind={kind} query={query} onQuery={setQuery} busy={busy}/>}
    <div className="collection-manager-list" ref={list} tabIndex={0} aria-label={`${kind}管理列表`}>{matches.map(group=><div className="collection-manager-row" key={group.id}>
      <strong>{group.name}</strong><span>{kind==='笔记集'?`${group.noteCount} 篇`:`${group.materialCount} 项`}</span>
      <IconButton icon="edit" label={`重命名${kind}：${group.name}`} disabled={busy} onClick={()=>onRename(group)}/>
      <IconButton icon="trash" label={`删除${kind}：${group.name}`} disabled={busy} onClick={()=>onRemove(group)}/>
    </div>)}{!matches.length&&<p className="collection-selection-caption">{collections.length?'没有匹配的分组，请换个关键词。':`还没有${kind}`}</p>}</div>
    <footer><button className="primary" disabled={busy} onClick={onClose}>完成管理</button></footer>
  </dialog>;
}
