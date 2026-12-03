export const materialNameMaxLength = 80;
export interface MaterialCollection { id: string; name: string; materialCount: number }
export interface MaterialSearchFilter {
  query?: string; usage?: 'all' | 'used' | 'unused'; collectionId?: string; uncollected?: boolean;
  createdFrom?: number; createdBefore?: number; materialId?: string;
  limit?: number; cursor?: { createdAt: number; id: string };
}
export function normalizeMaterialName(input: string): string | null {
  const name = input.trim();
  const hasControlOrLineBreak = Array.from(input).some(character => {
    const code = character.codePointAt(0)!;
    return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029;
  });
  return !name || name.length > materialNameMaxLength || hasControlOrLineBreak ? null : name;
}
