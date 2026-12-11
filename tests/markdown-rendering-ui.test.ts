// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { MarkdownContent } from '../src/renderer/src/MarkdownContent';
import { workbenchPage } from './support/workbench-page';

test('the editor and preview highlight a fenced language and copy its source verbatim', async () => {
  const page = await workbenchPage();
  try {
    await page.open('First');
    const source = '  const name: string = "InkNote";\n\tconsole.log(name);  \n';
    const text = '`inline`\n\n```TS example.ts\n' + source +
      '\n```\n\n~~~unknown-language\n<iframe>example</iframe>\n~~~';
    const editor = page.editor();
    await act(async () => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } }));
    await page.wait(() => Boolean(page.host.querySelector('.preview pre .md-token-keyword') && page.host.querySelector('.cm-content .md-token-keyword')));

    const preview = page.host.querySelector('.preview article')!;
    const blocks = preview.querySelectorAll('.markdown-code-block');
    expect(blocks).toHaveLength(2);
    expect(blocks[0].querySelector('.markdown-code-language')?.textContent).toBe('TypeScript');
    expect(blocks[0].querySelector('pre code')?.textContent).toBe(source);
    expect(blocks[1].querySelector('pre code')?.textContent).toBe('<iframe>example</iframe>');
    expect(blocks[1].querySelector('pre code span, iframe')).toBeNull();
    expect(preview.querySelector('.markdown-inline-code')?.textContent).toBe('inline');

    await act(async () => blocks[0].querySelector('button')!.click());
    expect(page.copied).toEqual([source]);
    expect(blocks[0].querySelector('[role="status"]')?.textContent).toBe('代码已复制');
  } finally {
    await page.close();
  }
});

test('wide tables keep table semantics and footnotes navigate within their own Markdown preview', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const markdown = 'Example[^例]. [External](https://example.invalid).\n\n' +
    '| Key | Value |\n| --- | ---: |\n| A | B |\n\n[^例]: A footnote.';
  try {
    await act(async () => root.render(createElement('div', null,
      createElement('section', null, createElement(MarkdownContent, { markdown })),
      createElement('section', null, createElement(MarkdownContent, { markdown })),
    )));
    const [first, second] = host.querySelectorAll('div > section:not(.footnotes)');
    const tableRegion = second.querySelector<HTMLElement>('.markdown-table-scroll')!;
    expect(tableRegion.tabIndex).toBe(0);
    expect(tableRegion.querySelector('table th')?.textContent).toBe('Key');
    expect(second.querySelector('.disabled-link')?.textContent).toBe('External');

    const firstRef = first.querySelector<HTMLAnchorElement>('a[data-footnote-ref]')!;
    const ref = second.querySelector<HTMLAnchorElement>('a[data-footnote-ref]')!;
    const back = second.querySelector<HTMLAnchorElement>('a[data-footnote-backref]')!;
    const target = document.getElementById(ref.hash.slice(1))!;
    const scrollTo = vi.fn();
    target.scrollIntoView = scrollTo;
    ref.scrollIntoView = scrollTo;
    expect(firstRef.hash).not.toBe(ref.hash);
    expect(second.contains(target)).toBe(true);
    ref.click();
    expect(document.activeElement).toBe(target);
    back.click();
    expect(document.activeElement).toBe(ref);
    expect(scrollTo).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test('single-pane preview shares footnote numbering and backlinks across document blocks', async () => {
  const page = await workbenchPage();
  try {
    await page.open('First');
    const editor = page.editor();
    const markdown = '# First\n\nOne[^a].\n\nTwo[^a].\n\n[^a]: Shared footnote.';
    await act(async () => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: markdown } }));
    await page.click('笔记预览');
    const preview = page.host.querySelector('.composition-preview')!;
    const refs = [...preview.querySelectorAll<HTMLAnchorElement>('[data-footnote-ref]')];
    const backs = [...preview.querySelectorAll<HTMLAnchorElement>('[data-footnote-backref]')];
    expect(refs).toHaveLength(2);
    expect(refs[0].hash).toBe(refs[1].hash);
    expect(refs.map(link => link.textContent)).toEqual(['1', '1']);
    expect(preview.querySelectorAll('[data-footnotes] li')).toHaveLength(1);
    expect(backs.map(link => link.hash)).toEqual(refs.map(link => '#' + link.id));
    const footnote = document.getElementById(refs[1].hash.slice(1))!;
    footnote.scrollIntoView = vi.fn();
    refs[1].scrollIntoView = vi.fn();
    refs[1].click();
    expect(document.activeElement).toBe(footnote);
    backs[1].click();
    expect(document.activeElement).toBe(refs[1]);
  } finally { await page.close(); }
});
