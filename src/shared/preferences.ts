import { z } from 'zod';
export const saveModeSchema = z.enum(['manual', 'auto']);
export type SaveMode = z.infer<typeof saveModeSchema>;
export interface EditorPreferences { saveMode: SaveMode }
