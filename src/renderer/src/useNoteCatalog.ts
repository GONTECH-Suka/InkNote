import { t } from '../../shared/i18n';
import { errorMessage, resultValue } from './user-feedback';
import { useEffect,useRef,useState } from 'react';
import type { NoteSummary,PageCursor,Result } from '../../shared/contracts';
import type { NoteCollection,NoteSearchFilter } from '../../shared/note-catalog';
import { emptyNoteDates,noteDateFilter,noteDateLabel,type NoteDateRange } from './note-dates';

export function catalogValue<T>(response:Result<T>):T { return resultValue(response, t('笔记操作未能完成，请稍后重试')); }

export function useNoteCatalog(ready:boolean){
  const [notes,setNotes]=useState<NoteSummary[]>([]),[collections,setCollections]=useState<NoteCollection[]>([]);
  const [query,setQuery]=useState(''),[scope,setScope]=useState('all');
  const [dateRange,setDateRange]=useState<NoteDateRange>(emptyNoteDates);
  const [cursor,setCursor]=useState<PageCursor>(),[loadingMore,setLoadingMore]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const filters:NoteSearchFilter=scope==='all'?{}:scope==='uncollected'?{uncollected:true}:{collectionId:scope};
  const params={query,...filters,...noteDateFilter(dateRange)},key=JSON.stringify(params),latest=useRef({params,key});latest.current={params,key};
  const request=useRef(0),mounted=useRef(true),pageKey=useRef('');
  useEffect(()=>()=>{mounted.current=false;request.current++;},[]);
  async function refresh(){
    const snapshot=latest.current,number=++request.current;setLoading(true);
    try{
      const [result,groups]=await Promise.all([window.inknote.notes.search(snapshot.params),window.inknote.collections?.list({})]);
      const page=catalogValue(result),available=groups?catalogValue(groups):[];
      if(mounted.current&&number===request.current&&snapshot.key===latest.current.key){setNotes(page.items);setCursor(page.nextCursor);setCollections(available);pageKey.current=snapshot.key;setError('');}
    }finally{if(mounted.current&&number===request.current)setLoading(false);}
  }
  async function loadMore(){
    if(!cursor||loadingMore||pageKey.current!==latest.current.key)return;
    const snapshot=latest.current,number=request.current;setLoadingMore(true);
    try{const page=catalogValue(await window.inknote.notes.search({...snapshot.params,cursor}));
      if(mounted.current&&number===request.current&&snapshot.key===latest.current.key){setNotes(old=>[...old,...page.items.filter(n=>!old.some(item=>item.id===n.id))]);setCursor(page.nextCursor);}
    }catch(cause){if(mounted.current&&number===request.current)setError(errorMessage(cause, t('笔记列表暂时无法读取，请稍后重试')));}
    finally{if(mounted.current)setLoadingMore(false);}
  }
  useEffect(()=>{if(ready)void refresh().catch(cause=>setError(errorMessage(cause, t('笔记列表暂时无法读取，请稍后重试'))));},[ready,key]);
  return {notes,collections,query,setQuery,scope,setScope(next:string){
    const nextFilters=next==='all'?{}:next==='uncollected'?{uncollected:true}:{collectionId:next};
    const params={query:latest.current.params.query,...nextFilters,...noteDateFilter(dateRange)};latest.current={params,key:JSON.stringify(params)};setScope(next);
  },refresh,loadMore,cursor,loadingMore,loading,error,dateRange,
    setDateRange(range:NoteDateRange){noteDateFilter(range);setDateRange(range);},dateLabel:noteDateLabel(dateRange),
    clearFilters(){setQuery('');setDateRange(emptyNoteDates);}};
}
export type NoteCatalogController=ReturnType<typeof useNoteCatalog>;
