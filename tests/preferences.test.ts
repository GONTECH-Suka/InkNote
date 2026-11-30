import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { createEditorPreferences } from '../src/main/preferences';

test('save mode defaults to manual and persists across restarts without replacing other preferences', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-preferences-'));
  try {
    const preferences = createEditorPreferences(folder);
    expect(await preferences.get()).toMatchObject({ ok: true, value: { saveMode: 'manual' } });
    await writeFile(join(folder, 'preferences.json'), JSON.stringify({ model: { name: 'keep-this' } }));
    expect(await preferences.setSaveMode({ saveMode: 'auto' })).toMatchObject({ ok: true, value: { saveMode: 'auto' } });
    expect(await createEditorPreferences(folder).get()).toMatchObject({ ok: true, value: { saveMode: 'auto' } });
    expect(JSON.parse(await readFile(join(folder, 'preferences.json'), 'utf8')).model).toEqual({ name: 'keep-this' });
  } finally { await rm(folder, { recursive: true, force: true }); }
});
