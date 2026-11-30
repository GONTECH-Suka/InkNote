import { useEffect, useRef } from 'react';
import type { SaveMode } from '../../shared/preferences';
export function SettingsDialog({ mode, busy, error, onChange, onClose }: {
  mode: SaveMode; busy: boolean; error: string; onChange(mode: SaveMode): void; onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (typeof dialog.current!.showModal === 'function') dialog.current!.showModal(); else dialog.current!.setAttribute('open', ''); }, []);
  return <dialog ref={dialog} className="confirm-dialog" aria-label="设置" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <h2>设置</h2><label className="save-mode-field">保存方式<select aria-label="保存方式" value={mode} disabled={busy} onChange={event => onChange(event.target.value as SaveMode)}>
      <option value="manual">手动保存</option><option value="auto">自动保存（停止输入 1 秒后）</option>
    </select></label><p className="settings-help">{mode === 'manual' ? '按 Ctrl+S 或点击“保存”写入笔记文件。' : '修改会自动写入笔记文件，也可以按 Ctrl+S 立即保存。'}</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="actions"><button disabled={busy} onClick={onClose}>完成</button></div>
  </dialog>;
}
