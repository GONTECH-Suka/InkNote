import type { MaterialSearchFilter } from '../../shared/materials';
import { emptyNoteDates, noteDateFilter, type NoteDateRange } from './note-dates';

export interface MaterialBrowserView { scope: string; query: string; usage: 'all' | 'used' | 'unused'; dateRange: NoteDateRange }
export const emptyMaterialView: MaterialBrowserView = { scope: 'all', query: '', usage: 'all', dateRange: emptyNoteDates };
export function materialFilters(view: MaterialBrowserView): MaterialSearchFilter {
  const dates = noteDateFilter(view.dateRange);
  return { query: view.query, usage: view.usage,
    ...(view.scope === 'all' ? {} : view.scope === 'uncollected' ? { uncollected: true } : { collectionId: view.scope }),
    ...(dates.modifiedFrom === undefined ? {} : { createdFrom: dates.modifiedFrom }),
    ...(dates.modifiedBefore === undefined ? {} : { createdBefore: dates.modifiedBefore }),
  };
}
export function materialCaptureContext(view: MaterialBrowserView) {
  return view.scope === 'all' || view.scope === 'uncollected' ? {} : { materialCollectionId: view.scope };
}
