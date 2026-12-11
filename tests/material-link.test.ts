import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { openLibrary } from '../src/service/library';
import type { Result } from '../src/shared/contracts';
function value<T>(result: Result<T>): T { if (!result.ok) throw Error(result.error.code); return result.value; }

const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6">
  <defs><linearGradient id="paint"><stop stop-color="#335577"/></linearGradient></defs>
  <style>
    @keyframes fade { from { opacity: 0.8 } to { opacity: 1 } }
    rect { fill: url(#paint); animation: fade 1s }
  </style>
  <rect width="8" height="6"/>
</svg>`);

test.each(['jpeg','png','svg'] as const)('inserting an original %s into an existing note saves a real local image link', async format => {
  const root = await mkdtemp(join(tmpdir(),'inknote-local-link-')), library = await openLibrary({selectedRoot:root});
  try {
    const api=library.connect('test'),bytes=format==='svg' ? svg : await sharp({create:{width:8,height:6,channels:3,background:'#fff'}}).toFormat(format).toBuffer();
    const material=value(await library.importCaptured({importId:randomUUID(),bytes,importKind:'file',fileName:`Diagram.${format}`}));
    expect(value(await api.materials.get({materialId:material.materialId})).name).toBe('Diagram');
    const output=value(await api.images.prepareOutput({spec:{materialId:material.materialId,editSeq:0,range:'full',includeAnnotations:true}}));
    if(output.kind!=='ready')throw Error('Expected an unchanged original');
    const seed=value(await api.materials.prepareDraft({orderedMaterialIds:[material.materialId],expectedEditSeqs:[0],selectedAssetIds:[output.asset.assetId],trackUsageOnly:true}));
    const blank=value(await api.drafts.open({intent:'create'})),lease=value(await api.drafts.acquireEditor({draftId:blank.id}));
    const saved=value(await api.notes.save({draftId:blank.id,expectedEditSeq:0}));
    value(await api.drafts.close({draftId:blank.id,leaseId:lease.leaseId,action:'retain'}));
    const draft=value(await api.drafts.open({intent:'edit',noteId:saved.noteId!})),editor=value(await api.drafts.acquireEditor({draftId:draft.id}));
    value(await api.drafts.save({draftId:draft.id,leaseId:editor.leaseId,editSeq:draft.editSeq+1,content:{bodyMarkdown:`# Existing\n\n${seed.insertionMarkdown}`,attachmentAssetIds:[]}}));
    value(await api.notes.save({draftId:draft.id,expectedEditSeq:draft.editSeq+1}));
    const note=value(await api.notes.read({noteId:saved.noteId!})),link=note.bodyMarkdown.match(/\.\.\/assets\/[^)]+/)![0];
    expect(link).toContain(format === 'svg' ? '../assets/svg/' : '../assets/images/');
    expect(await readFile(join(root,'notes',link))).toEqual(bytes);
    expect(link.endsWith(format==='jpeg'?'.jpg':`.${format}`)).toBe(true);
    if (format === 'svg') {
      expect(note.images).toMatchObject([{ mime: 'image/svg+xml', width: 8, height: 6, availability: 'ready' }]);
      const preview = value(await library.readAsset({ assetId: material.asset.assetId }));
      expect(preview.mime).toBe('image/png');
      expect(await sharp(preview.bytes).metadata()).toMatchObject({ format: 'png', width: 8, height: 6 });
    }
  } finally {library.close();await rm(root,{recursive:true,force:true});}
});

test('SVG imports reject executable content and external resources before saving a material', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-svg-validation-'));
  const library = await openLibrary({ selectedRoot: root });
  try {
    const blocked = [
      '<script>void(0)</script>',
      '<metadata><script>void(0)</script></metadata>',
      '<metadata xmlns:xhtml="http://www.w3.org/1999/xhtml"><xhtml:div/></metadata>',
      '<image href="data:image/png;base64,PHN2Zy8+"/>',
      '<rect onload="void(0)" width="8" height="6"/>',
    ];
    const external = [
      '<a href="https://example.invalid/"><rect width="8" height="6"/></a>',
      '<image href="https://example.invalid/image.png"/>',
      '<defs><filter id="image"><feImage href="https://example.invalid/image.png"/></filter></defs>',
      '<rect width="8" height="6" fill="url(https://example.invalid/paint.svg)"/>',
      '<style>rect {fill: url(https://example.invalid/paint.svg)}</style>',
      '<style>@keyframes fade { to { fill: url(https://example.invalid/paint.svg) } }</style>',
      '<style>@import "https://example.invalid/theme.css"; @keyframes fade { to { opacity: 1 } }</style>',
      '<style>@font-face { font-family: Diagram; src: url(https://example.invalid/fonts.woff2) }</style>',
      '<style>@media print { rect { filter: url(https://example.invalid/filter.svg) } }</style>',
    ];
    for (const [elements, code] of [[blocked, 'SVG_CONTENT_UNSUPPORTED'], [external, 'SVG_EXTERNAL_RESOURCE']] as const) for (const element of elements) {
      const bytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6">${element}</svg>`);
      const result = await library.importCaptured({ importId: randomUUID(), bytes, importKind: 'file', fileName: 'diagram.svg' });
      expect(result).toMatchObject({ ok: false, error: { code } });
    }
    const withDtd = Buffer.from('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"/>');
    expect(await library.importCaptured({ importId: randomUUID(), bytes: withDtd, importKind: 'file', fileName: 'diagram.svg' }))
      .toMatchObject({ ok: false, error: { code: 'SVG_DOCTYPE_UNSUPPORTED' } });
    const withHtml = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><foreignObject width="8" height="6"><div xmlns="http://www.w3.org/1999/xhtml">Text</div></foreignObject></svg>');
    expect(await library.importCaptured({ importId: randomUUID(), bytes: withHtml, importKind: 'file', fileName: 'diagram.svg' }))
      .toMatchObject({ ok: false, error: { code: 'SVG_HTML_LABELS_UNSUPPORTED' } });
    for (const format of ['gif', 'webp'] as const) {
      const image = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#335577' } }).toFormat(format).toBuffer();
      const bytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6">
        <image width="8" height="6" href="data:image/${format};base64,${image.toString('base64')}"/>
      </svg>`);
      expect(await library.importCaptured({ importId: randomUUID(), bytes, importKind: 'file', fileName: 'diagram.svg' }))
        .toMatchObject({ ok: false, error: { code: 'SVG_EMBEDDED_IMAGE_UNSUPPORTED' } });
    }
    expect(value(await library.connect('test').materials.search({})).items).toEqual([]);
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test('SVG imports preserve descriptive metadata and render a self-contained PNG', async () => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-svg-embedded-'));
  const library = await openLibrary({ selectedRoot: root });
  try {
    const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#335577' } }).png().toBuffer();
    const bytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6">
      <metadata><license xmlns="urn:example">Example author</license></metadata>
      <image width="8" height="6" href="data:image/png;base64,${png.toString('base64')}"/>
    </svg>`);
    const imported = value(await library.importCaptured({ importId: randomUUID(), bytes, importKind: 'file', fileName: 'diagram.svg' }));
    expect(await readFile(join(root, 'assets', 'svg', `${imported.asset.assetId}.svg`))).toEqual(bytes);
    const preview = value(await library.readAsset({ assetId: imported.asset.assetId }));
    const pixel = await sharp(preview.bytes).extract({ left: 2, top: 2, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    expect(pixel).toEqual(Buffer.from([51, 85, 119]));
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});

test.each([
  ['conditional CSS and quoted style values', () => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6">
    <style>
      @layer diagram;
      @media (prefers-color-scheme: dark) { rect { fill: #335577 } }
      @supports (display: grid) { #box { font-family: "Icons @ InkNote" } }
      @font-face { font-family: Diagram; src: local("Arial") }
    </style>
    <rect id="box" style="font-family: 'Symbols @ Local'" width="8" height="6"/>
  </svg>`)],
  ['local view, link and encoded fragment', () => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6">
    <view id="main" viewBox="0 0 8 6"/>
    <defs><rect id="tile" width="8" height="6"/></defs>
    <a href="#main"><use href="#%74ile"/></a>
  </svg>`)],
  ['filter with a local image reference', () => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6">
    <defs>
      <rect id="tile" width="8" height="6" fill="#335577"/>
      <filter id="texture"><feImage href="#tile"/></filter>
    </defs>
    <rect width="8" height="6" filter="url('#texture')"/>
  </svg>`)],
  ['UTF-16 with a matching declaration', () => Buffer.from('\uFEFF<?xml version="1.0" encoding="UTF-16"?><svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><rect width="8" height="6"/></svg>', 'utf16le')],
  ['an SVG document type without external files', () => Buffer.from('<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" width="8" height="6"><rect width="8" height="6"/></svg>')],
  ['embedded JPEG', async () => {
    const jpeg = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#335577' } }).jpeg().toBuffer();
    return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="6">
      <image width="8" height="6" href="data:image/jpeg;base64,${jpeg.toString('base64')}"/>
    </svg>`);
  }],
] as const)('SVG imports preserve %s and generate a preview', async (_name, source) => {
  const root = await mkdtemp(join(tmpdir(), 'inknote-svg-compatibility-'));
  const library = await openLibrary({ selectedRoot: root });
  try {
    const bytes = await source();
    const imported = value(await library.importCaptured({ importId: randomUUID(), bytes, importKind: 'file', fileName: 'diagram.svg' }));
    expect(await readFile(join(root, 'assets', 'svg', `${imported.asset.assetId}.svg`))).toEqual(bytes);
    const preview = value(await library.readAsset({ assetId: imported.asset.assetId }));
    expect(await sharp(preview.bytes).metadata()).toMatchObject({ format: 'png', width: 8, height: 6 });
    if (_name === 'embedded JPEG' || _name === 'filter with a local image reference') {
      const pixel = await sharp(preview.bytes).extract({ left: 2, top: 2, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      for (const [index, channel] of [51, 85, 119].entries()) expect(Math.abs(pixel[index] - channel)).toBeLessThanOrEqual(3);
    }
  } finally { library.close(); await rm(root, { recursive: true, force: true }); }
});
