import { t } from '../../shared/i18n';
import { Icon } from './Icon';

export function CollectionSearch({kind,query,onQuery,busy}:{kind:'笔记集'|'素材集';query:string;onQuery(query:string):void;busy:boolean}){
  return <label className="collection-search"><Icon name="search"/><input aria-label={t('搜索{{1}}', { 1: t(kind) })} placeholder={t('搜索{{1}}', { 1: t(kind) })} value={query} maxLength={80} disabled={busy} onChange={event=>onQuery(event.target.value)}/>{query&&<button type="button" aria-label={t('清除{{1}}搜索', { 1: t(kind) })} disabled={busy} onClick={()=>onQuery('')}><Icon name="close"/></button>}</label>;
}
