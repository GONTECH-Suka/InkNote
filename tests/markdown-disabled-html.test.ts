import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { MarkdownContent } from '../src/renderer/src/MarkdownContent';

test.each([
  '<iframe src="https://example.invalid/embed">embedded source</iframe>',
  '<script>window.unwanted = true</script>',
  '<img src="https://example.invalid/image.png" onerror="alert(1)">',
])('disabled HTML stays visible as inert source: %s', source => {
  const html=renderToStaticMarkup(createElement(MarkdownContent,{markdown:`before\n\n${source}\n\nafter`}));
  expect(html).toContain('已禁用');
  expect(html).toContain('before');expect(html).toContain('after');
  expect(html).toContain(source.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#x27;'));
  expect(html).not.toMatch(/<(iframe|script|img)\b/i);
});

test('HTML code examples remain ordinary fenced code',()=>{
  const html=renderToStaticMarkup(createElement(MarkdownContent,{markdown:'```html\n<iframe src="example"></iframe>\n```'}));
  expect(html).toMatch(/<pre\b[^>]*><code>&lt;iframe/);
  expect(html).not.toMatch(/<iframe\b|已禁用/);
});
