import { useEffect, useId, useRef, useState } from 'react';

export function WorkspaceMissingDialog() {
  const [dismissed, setDismissed] = useState(false), dialog = useRef<HTMLDialogElement>(null), title = useId();
  useEffect(() => {
    const node = dialog.current;
    if (node) { if (typeof node.showModal === 'function') node.showModal(); else node.setAttribute('open', ''); node.querySelector('button')?.focus(); }
  }, []);
  if (dismissed) return null;
  return <dialog ref={dialog} className="confirm-dialog" role="alertdialog" aria-labelledby={title} aria-modal="true" onCancel={event => { event.preventDefault(); setDismissed(true); }}>
    <h2 id={title}>找不到工作区</h2>
    <div className="confirm-description"><p>原目录已移动、改名或暂时不可访问。<strong>工作区信息已保留。</strong></p><p>请在软件内打开移动后的工作区文件夹。</p></div>
    <div className="actions"><button className="primary" onClick={() => setDismissed(true)}>知道了</button></div>
  </dialog>;
}
