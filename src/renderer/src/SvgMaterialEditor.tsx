import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { MaterialSnapshot, Result } from '../../shared/contracts';
import { t } from '../../shared/i18n';
import { errorMessage, userMessage, UserFacingError } from './user-feedback';
import './svg-material-editor.css';

export interface SvgMaterialEditorHandle {
  flush(): Promise<void>; hasUnsavedChanges(): boolean; save(): Promise<void>; waitForSave(): Promise<void>;
}

function readSvgResult<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  const code = result.error.code;
  throw new UserFacingError(code === 'IMAGE_FORMAT_UNSUPPORTED' ? t('请检查 SVG 源码的 XML 语法') : userMessage(code));
}

export const SvgMaterialEditor = forwardRef<SvgMaterialEditorHandle, {
  material: MaterialSnapshot; readOnly: boolean; offline: boolean; refreshVersion: number; onSaved(material: MaterialSnapshot): void;
}>(function SvgMaterialEditor({ material, readOnly, offline, refreshVersion, onSaved }, ref) {
  const images = window.inknote.images;
  const [baseline, setBaseline] = useState<{ source: string; revision: string }>();
  const [source, setSource] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<{ source: string; blob: Blob } | { source: string; error: string }>();
  const [previewUrl, setPreviewUrl] = useState<{ blob: Blob; url: string }>();
  const [fileError, setFileError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const pendingSave = useRef<Promise<void> | null>(null);
  const pendingPreview = useRef<Promise<void> | null>(null);
  const original = useRef<typeof baseline>(undefined);
  const draft = useRef('');
  const dirty = Boolean(baseline && source !== baseline.source);
  function hasUnsavedChanges() { return Boolean(original.current && draft.current !== original.current.source); }

  useImperativeHandle(ref, () => ({
    hasUnsavedChanges,
    save,
    async waitForSave() { await pendingSave.current?.catch(() => {}); },
    async flush() {
      await pendingSave.current;
      if (hasUnsavedChanges()) throw new UserFacingError(t('请先保存或放弃 SVG 修改'));
    },
  }));

  useEffect(() => {
    if (offline || hasUnsavedChanges() || pendingSave.current) return;
    let active = true;
    setFileError('');
    void images.getSvgSource({ materialId: material.id }).then(result => {
      const file = readSvgResult(result);
      if (!active || hasUnsavedChanges() || pendingSave.current) return;
      original.current = file;
      draft.current = file.source;
      setBaseline(file);
      setSource(file.source);
    }).catch(cause => { if (active && !hasUnsavedChanges()) setFileError(errorMessage(cause, t('SVG 源码无法读取'))); });
    return () => { active = false; };
  }, [images, material.id, offline, attempt, refreshVersion]);

  const loaded = Boolean(baseline);
  useEffect(() => {
    if (!loaded || offline) return;
    let active = true;
    const timer = setTimeout(() => {
      const task = (pendingPreview.current ?? Promise.resolve()).then(async () => {
        if (!active) return;
        try {
          const bytes = readSvgResult(await images.previewSvg({ source }));
          if (active) setPreview({ source, blob: new Blob([new Uint8Array(bytes)], { type: 'image/png' }) });
        } catch (cause) {
          if (active) setPreview({ source, error: errorMessage(cause, t('SVG 预览无法显示')) });
        }
      });
      pendingPreview.current = task;
      void task.then(() => { if (pendingPreview.current === task) pendingPreview.current = null; });
    }, 280);
    return () => { active = false; clearTimeout(timer); };
  }, [images, loaded, offline, source]);
  const blob = preview?.source === source && 'blob' in preview ? preview.blob : undefined;
  const previewError = preview?.source === source && 'error' in preview ? preview.error : '';
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    setPreviewUrl({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  async function save() {
    if (pendingSave.current) return pendingSave.current;
    const baseline = original.current, source = draft.current;
    if (!baseline || source === baseline.source) return;
    if (offline) throw new UserFacingError(t('工作区已断开'));
    setSaving(true); setSaveError('');
    try {
      const request = images.saveSvg({ materialId: material.id, source, expectedRevision: baseline.revision }).then(result => {
        const saved = readSvgResult(result);
        original.current = { source, revision: saved.revision };
        setBaseline(original.current);
        onSaved(saved.material);
      });
      pendingSave.current = request;
      await request;
    } finally {
      pendingSave.current = null;
      setSaving(false);
    }
  }

  function saveFromEditor() {
    if (!readOnly) void save().catch(cause => setSaveError(errorMessage(cause)));
  }

  function discard() {
    if (!baseline) return;
    draft.current = baseline.source;
    setSource(baseline.source);
    setPreview(undefined);
    setSaveError('');
    setAttempt(value => value + 1);
  }

  return <section className="svg-material-editor" aria-label={t('SVG 编辑器')}>
    <div className="svg-material-tools">
      <span role="status">{saving ? t('正在保存…') : baseline ? dirty ? t('未保存') : t('已保存') : ''}</span>
      {dirty && <button type="button" disabled={saving || readOnly && !offline} onClick={discard}>{t('放弃修改')}</button>}
      <button type="button" className="primary" disabled={readOnly || saving || !dirty} onClick={saveFromEditor}>{t('保存 SVG')}</button>
    </div>
    {saveError && <p className="svg-material-error" role="alert">{saveError}</p>}
    {fileError && <div className="svg-material-error"><p role="alert">{fileError}</p><button type="button" disabled={readOnly} onClick={() => setAttempt(value => value + 1)}>{t('重新读取')}</button></div>}
    {baseline ? <div className="svg-material-panes">
      <label className="svg-source"><span>{t('SVG 源码')}</span><textarea value={source} spellCheck={false} readOnly={readOnly || saving}
        onChange={event => { draft.current = event.target.value; setSource(draft.current); setSaveError(''); }} onKeyDown={event => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); saveFromEditor(); }
        }} /></label>
      <section className="svg-preview" aria-label={t('SVG 预览')}><h2>{t('SVG 预览')}</h2><div className="svg-preview-image">
        {previewUrl && previewUrl.blob === blob ? <img src={previewUrl.url} alt={material.name} /> : <p className={previewError ? 'svg-material-error' : undefined} role="status">{offline ? t('工作区已断开') : previewError || t('正在生成 SVG 预览…')}</p>}
      </div></section>
    </div> : !fileError && <p role="status">{offline ? t('工作区已断开') : t('正在读取 SVG 源码…')}</p>}
  </section>;
});
