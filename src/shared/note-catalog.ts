export interface NoteCollection { id: string; name: string; noteCount: number }
export interface NoteSearchFilter { collectionId?: string; uncollected?: boolean; modifiedFrom?: number; modifiedBefore?: number }
export interface MembershipChange { collectionId: string; included: boolean }
