import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { tagHighlighter, tags } from '@lezer/highlight';

export function markdownCodeLanguage(info: string) {
  const name = info.trim().toLowerCase();
  return LanguageDescription.matchLanguageName(languages, name, false)
    ?? languages.find(language => language.extensions.includes(name))
    ?? null;
}

// Share token styles between the editable Markdown and its rendered code blocks.
export const codeHighlighting = tagHighlighter([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], class: 'md-token-keyword' },
  { tag: [tags.string, tags.regexp, tags.escape], class: 'md-token-string' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], class: 'md-token-literal' },
  { tag: tags.comment, class: 'md-token-comment' },
  { tag: [tags.typeName, tags.className, tags.tagName], class: 'md-token-type' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.attributeName, tags.propertyName], class: 'md-token-name' },
  { tag: [tags.meta, tags.processingInstruction], class: 'md-token-meta' },
  { tag: tags.inserted, class: 'md-token-inserted' },
  { tag: tags.deleted, class: 'md-token-deleted' },
]);
