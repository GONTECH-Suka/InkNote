import { t } from '../../shared/i18n';
import { UserFacingError } from './user-feedback';
import type { NoteSearchFilter } from '../../shared/note-catalog';
export interface NoteDateRange { preset:'all'|'today'|'7d'|'30d'|'custom';from:string;to:string }
export const emptyNoteDates:NoteDateRange={preset:'all',from:'',to:''};
function day(text:string){
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(text);if(!match)throw new UserFacingError(t('请选择有效日期'));
  const [year,month,date]=match.slice(1).map(Number),value=new Date(year,month-1,date);
  if(year<1970||value.getFullYear()!==year||value.getMonth()!==month-1||value.getDate()!==date)throw new UserFacingError(t('请选择 1970 年及以后的有效日期'));
  return value;
}
export function noteDateFilter(range:NoteDateRange):Pick<NoteSearchFilter,'modifiedFrom'|'modifiedBefore'>{
  if(range.preset==='all')return {};
  if(range.preset!=='custom'){
    const now=new Date(),days=range.preset==='today'?1:range.preset==='7d'?7:30;
    return {modifiedFrom:new Date(now.getFullYear(),now.getMonth(),now.getDate()-days+1).getTime(),modifiedBefore:new Date(now.getFullYear(),now.getMonth(),now.getDate()+1).getTime()};
  }
  const from=range.from?day(range.from):undefined,to=range.to?day(range.to):undefined;
  if(from&&to&&from>to)throw new UserFacingError(t('结束日期不能早于开始日期'));
  return {...(from?{modifiedFrom:Math.max(0,from.getTime())}:{}),...(to?{modifiedBefore:new Date(to.getFullYear(),to.getMonth(),to.getDate()+1).getTime()}: {})};
}
export function noteDateLabel(range:NoteDateRange){
  if(range.preset==='all')return '';
  if(range.preset!=='custom')return {today:t('今天'),'7d':t('最近 7 天'),'30d':t('最近 30 天')}[range.preset];
  return range.from&&range.to?t('{{1}} 至 {{2}}', { 1: range.from, 2: range.to }):range.from?t('{{1}} 起', { 1: range.from }):range.to?t('截至 {{1}}', { 1: range.to }):'';
}
