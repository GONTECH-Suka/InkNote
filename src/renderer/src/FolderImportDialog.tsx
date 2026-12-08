import { useEffect, useId, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import type { InkNoteBridge } from '../../shared/bridge';
import type { FolderImportIssue, FolderImportPreview, FolderImportProgress, ImportedFolder } from '../../shared/folder-import';
import { ErrorPopup } from './ErrorPopup';
import { InlineNotice } from './InlineNotice';
import { Icon } from './Icon';
import { errorMessage, resultValue } from './user-feedback';
import './folder-import.css';

const issueLabels: Record<FolderImportIssue['reason'], string> = {
  noteUnreadable: '无法读取笔记或编码不受支持', noteTooLarge: '笔记超过大小限制', invalidPath: '路径冲突或名称不可用',
  missingImage: '找不到图片', unsupportedImage: '图片损坏、超限或格式不受支持', outsideImage: '图片路径超出导入范围',
  missingLink: '链接目标未导入', unsupportedEmbed: '嵌入格式暂不受支持', recovery: '上次导入中断，此路径需要检查',
};

export function FolderImportDialog({ initialPreview, runtime, workspacePath, onClose, onChooseAnother, onImported, onOpenNote }: {
  initialPreview: FolderImportPreview; runtime: InkNoteBridge['runtime']; workspacePath: string;
  onClose(): void; onChooseAnother(): void; onImported(): void; onOpenNote(id: string): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), titleId = useId();
  const [preview, setPreview] = useState<FolderImportPreview | undefined>(initialPreview), [result, setResult] = useState<ImportedFolder>();
  const [progress, setProgress] = useState<FolderImportProgress>();
  const [working, setWorking] = useState(false), [stopping, setStopping] = useState(false);
  const [createCollection, setCreateCollection] = useState(false), [error, setError] = useState(''), [changed, setChanged] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const node = dialog.current!;
    const previousFocus = document.activeElement;
    if (typeof node.showModal === 'function' && !node.open) node.showModal(); else node.setAttribute('open', '');
    const unsubscribe = runtime.onFolderImportProgress?.(setProgress);
    return () => {
      alive.current = false; unsubscribe?.();
      if (previousFocus instanceof HTMLElement && previousFocus !== document.body && previousFocus.isConnected) previousFocus.focus();
      else document.querySelector<HTMLButtonElement>('.workspace-menu-trigger')?.focus();
    };
  }, []);
  async function close() {
    if (stopping || working && (!progress || progress.phase === 'publish')) return;
    if (result || !preview && !working) { onClose(); return; }
    setStopping(true);
    try {
      const response = await runtime.cancelFolderImport!(preview?.id);
      resultValue(response);
      if (!working) onClose();
    } catch (cause) { setError(errorMessage(cause)); setStopping(false); }
  }
  async function confirm() {
    if (!preview || working || stopping) return;
    setWorking(true); setChanged(false); setError(''); setProgress({ phase: 'scan', done: 0 });
    try {
      const response = await runtime.confirmFolderImport!({ id: preview.id, createCollection, copyAgain: Boolean(preview.previous) });
      if (!alive.current) return;
      if (!response.ok && response.error.code === 'CANCELLED') { onClose(); return; }
      if (!response.ok && ['FOLDER_IMPORT_EXPIRED', 'FOLDER_IMPORT_RECOVERY', 'FOLDER_IMPORT_SOURCE_UNREADABLE'].includes(response.error.code)) setPreview(undefined);
      const outcome = resultValue(response);
      if (outcome.kind === 'review') { setPreview(outcome.preview); setChanged(true); }
      else { setResult(outcome); onImported(); }
    } catch (cause) { if (alive.current) setError(errorMessage(cause)); }
    finally { if (alive.current) { setWorking(false); setStopping(false); } }
  }
  const report = result ?? preview;
  const pending = progress?.phase === 'copy' ? t('正在复制笔记和图片…') : progress?.phase === 'publish' ? t('正在完成导入…') : t('正在检查文件夹…');
  return <dialog ref={dialog} className="confirm-dialog folder-import-dialog" aria-labelledby={titleId} aria-modal="true"
    onCancel={event => { event.preventDefault(); void close(); }}>
    <h2 id={titleId}>{t('导入笔记文件夹')}</h2>
    {working && <div className="folder-import-progress" role="status">
      <span>{pending}</span><progress aria-label={pending} max={progress?.total || undefined} value={progress?.total ? progress.done : undefined} />
    </div>}
    {!working && report && <div className="folder-import-report">
      {result ? <InlineNotice message={t('已导入 {{1}} 篇笔记和 {{2}} 张图片', { 1: result.noteCount, 2: result.imageCount })} /> : preview && <>
        <div className="folder-import-summary" title={workspacePath && `${workspacePath} / notes / ${preview.name}`}>
          <span className="folder-import-mark"><Icon name="folder" /></span>
          <div><strong>{preview.name}</strong><p>{!preview.noteCount ? t('没有可导入的 Markdown 笔记') : preview.imageCount
            ? t('{{1}} 篇笔记 · {{2}} 张图片', { 1: preview.noteCount, 2: preview.imageCount })
            : t('{{1}} 篇笔记', { 1: preview.noteCount })}</p></div>
        </div>
        {changed && <p role="status">{t('导入内容或位置有变化，请重新确认')}</p>}
        {preview.previous && <div className="folder-import-duplicate"><span>{t('此文件夹已导入')}</span><button type="button" onClick={() => setResult(preview.previous)}>{t('查看导入结果')}</button></div>}
        {preview.noteCount > 0 && <label className="folder-import-collection">
          <input type="checkbox" aria-label={t('创建笔记集「{{1}}」', { 1: preview.collectionName })} checked={createCollection} onChange={event => setCreateCollection(event.target.checked)} />
          <span>{t('创建笔记集「{{1}}」', { 1: preview.collectionName })}</span>
        </label>}
      </>}
      {report.issueCount > 0 && <details className="folder-import-details"><summary>{t('查看 {{1}} 处待检查项', { 1: report.issueCount })}</summary>
        <ul>{report.issues.map((issue, index) => <li key={index}><strong>{issue.note}</strong><span>{t(issueLabels[issue.reason])}{issue.reference && ` · ${issue.reference}`}</span></li>)}</ul>
        {report.issues.length < report.issueCount && <p>{t('仅显示前 {{1}} 项', { 1: report.issues.length })}</p>}
      </details>}
      {result && <details className="folder-import-details"><summary>{t('查看导入的笔记')}</summary>
        <ul>{result.notes.map(note => <li key={note.id}><button onClick={() => onOpenNote(note.id)}>{note.path}</button></li>)}</ul>
      </details>}
    </div>}
    <div className="actions">
      <button onClick={() => void close()} disabled={stopping || working && (!progress || progress.phase === 'publish')}>{result ? t('关闭') : t('取消')}</button>
      {!working && !result && (!preview || !preview.noteCount) && <button className="primary" onClick={onChooseAnother}>{t('选择其他文件夹')}</button>}
      {!working && !result && Boolean(preview?.noteCount) && <button className="primary" disabled={stopping} onClick={() => void confirm()}>
        {preview?.previous ? t('再导入一份') : t('确认导入')}
      </button>}
    </div>
    <ErrorPopup message={error} onDismiss={() => setError('')} />
  </dialog>;
}
