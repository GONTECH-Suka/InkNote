import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
import { commandSchemas } from '../src/shared/commands';
import type { PageCursor, Result } from '../src/shared/contracts';

function value<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error.code); return result.value; }
test('resumable drafts can all be reached through validated pages without duplicates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-draft-pages-'));
  const library = await openLibrary({ selectedRoot: root });
  try {
    const api = library.connect('window'); const expected: string[] = [];
    for (let index = 0; index < 7; index++) {
      const draft = value(await api.drafts.open({ intent: 'create' })); expected.push(draft.id);
      const editor = value(await api.drafts.acquireEditor({ draftId: draft.id }));
      value(await api.drafts.close({ draftId: draft.id, leaseId: editor.leaseId, action: 'retain' }));
    }
    const ids: string[] = []; let cursor: PageCursor | undefined;
    do {
      const request = commandSchemas['drafts.list'].parse({ filter: 'resumable', limit: 2, ...(cursor ? { cursor } : {}) });
      const page = value(await api.drafts.list(request)); ids.push(...page.items.map(item => item.id));
      cursor = (page as { nextCursor?: PageCursor }).nextCursor;
      if (ids.length < expected.length) expect(cursor).toBeDefined();
    } while (cursor);
    expect(ids).toHaveLength(7); expect(new Set(ids)).toEqual(new Set(expected));
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});
