import { z } from 'zod';
import { languages } from './i18n';
export const saveModeSchema = z.enum(['manual', 'auto']);
export const languageSchema = z.enum(languages);
export type SaveMode = z.infer<typeof saveModeSchema>;
export interface EditorPreferences { saveMode: SaveMode }
