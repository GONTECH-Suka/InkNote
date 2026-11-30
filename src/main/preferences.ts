import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import { saveModeSchema, type EditorPreferences } from '../shared/preferences';
import type { Result } from '../shared/contracts';

export function createEditorPreferences(directory: string) {
  const path = join(directory, 'preferences.json'); let queue: Promise<unknown> = Promise.resolve();
  async function read(): Promise<Record<string, unknown>> {
    try {
      const value: unknown = JSON.parse(await readFile(path, 'utf8'));
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw Error('INVALID_PREFERENCES');
      return value as Record<string, unknown>;
    } catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw cause; }
  }
  async function result(run: () => Promise<EditorPreferences>): Promise<Result<EditorPreferences>> {
    try { return { ok: true, value: await run() }; }
    catch { return { ok: false, error: { code: 'PREFERENCES_UNAVAILABLE', messageKey: 'PREFERENCES_UNAVAILABLE', actions: [] } }; }
  }
  return {
    get: () => result(async () => { await queue.catch(() => {}); const data = await read(); return { saveMode: saveModeSchema.parse(data.editorSaveMode ?? 'manual') }; }),
    setSaveMode: (input: EditorPreferences) => {
      const task = queue.catch(() => {}).then(async () => {
        const saveMode = saveModeSchema.parse(input.saveMode); const data = await read();
        await mkdir(directory, { recursive: true });
        await writeFileAtomic(path, JSON.stringify({ ...data, editorSaveMode: saveMode }), { fsync: true });
        return { saveMode };
      });
      queue = task; return result(() => task);
    },
  };
}
