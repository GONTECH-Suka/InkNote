import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { LanguageDescription } from '@codemirror/language';
import { highlightTree } from '@lezer/highlight';
import type { Components } from 'react-markdown';
import { t } from '../../shared/i18n';
import { codeHighlighting, markdownCodeLanguage } from './markdown-code';

function CodeText({ source, language }: { source: string; language: LanguageDescription | null }) {
  const [support, setSupport] = useState(() => language?.support);
  useEffect(() => {
    if (!language || support) return;
    let active = true;
    void language.load().then(loaded => {
      if (active) setSupport(loaded);
    }, () => {
      // The source is already visible when a grammar chunk is unavailable.
    });
    return () => { active = false; };
  }, [language, support]);

  return useMemo(() => {
    if (!support) return source;
    const parts: ReactNode[] = [];
    let end = 0;
    highlightTree(support.language.parser.parse(source), codeHighlighting, (from, to, classes) => {
      if (from > end) parts.push(source.slice(end, from));
      parts.push(<span className={classes} key={from}>{source.slice(from, to)}</span>);
      end = to;
    });
    if (end < source.length) parts.push(source.slice(end));
    return parts;
  }, [source, support]);
}

function CodeBlock({ source, info }: { source: string; info: string }) {
  const language = markdownCodeLanguage(info);
  // Keep pasted logs and other large blocks readable without creating thousands of spans.
  const highlight = source.length <= 30_000 ? language : null;
  const [copyResult, setCopyResult] = useState<{ source: string; ok: boolean }>();
  const label = language?.name || info || t('纯文本');
  const result = copyResult?.source === source ? copyResult : undefined;
  async function copy() {
    try {
      await window.inknote.runtime.copyText(source);
      setCopyResult({ source, ok: true });
    } catch {
      setCopyResult({ source, ok: false });
    }
  }

  return <div className="markdown-code-block">
    <div className="markdown-code-toolbar">
      <span className="markdown-code-language" title={label}>{label}</span>
      <button type="button" onClick={() => { void copy(); }} disabled={!source}>{t('复制代码')}</button>
      <span className={result?.ok === false ? 'markdown-code-error' : 'markdown-code-status'} role="status">
        {result ? t(result.ok ? '代码已复制' : '复制代码失败') : ''}
      </span>
    </div>
    <pre tabIndex={0} aria-label={t('代码块：{{1}}', { 1: label })}><code>
      <CodeText key={highlight?.name} source={source} language={highlight} />
    </code></pre>
  </div>;
}

export const MarkdownCodeBlock: NonNullable<Components['pre']> = ({ node, children }) => {
  const code = node?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>;
  const classNames = code.properties.className;
  const language = Array.isArray(classNames)
    ? classNames.find((value): value is string => typeof value === 'string' && value.startsWith('language-'))
    : undefined;
  // The Markdown renderer adds a final newline of its own. Remove exactly that one.
  const raw = code.children.map(child => child.type === 'text' ? child.value : '').join('');
  const source = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  return <CodeBlock source={source} info={language?.slice('language-'.length) ?? ''} />;
};
