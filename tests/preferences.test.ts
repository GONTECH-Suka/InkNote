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

test('interface language defaults to English and remembers a saved Chinese preference', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'inknote-language-'));
  try {
    const preferences = createEditorPreferences(folder);
    expect(await preferences.getLanguage()).toEqual({ ok: true, value: 'en-US' });
    await writeFile(join(folder, 'preferences.json'), JSON.stringify({ editorSaveMode: 'manual' }));
    expect(await preferences.getLanguage()).toEqual({ ok: true, value: 'en-US' });
    await Promise.all([preferences.setSaveMode({ saveMode: 'auto' }), preferences.setLanguage('zh-CN')]);
    const reopened = createEditorPreferences(folder);
    expect(await reopened.getLanguage()).toEqual({ ok: true, value: 'zh-CN' });
    expect(await reopened.get()).toMatchObject({ ok: true, value: { saveMode: 'auto' } });
  } finally { await rm(folder, { recursive: true, force: true }); }
});
