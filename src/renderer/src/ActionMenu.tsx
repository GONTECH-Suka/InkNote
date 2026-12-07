import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { Icon } from './Icon';

export interface MenuAction { label: string; icon?: ComponentProps<typeof Icon>['name']; disabled?: boolean; danger?: boolean; onClick(): void }
export function ActionMenu({ label, items, disabled, upwards = false, variant = 'icon' }: { label: string; items: MenuAction[]; disabled?: boolean; upwards?: boolean; variant?: 'icon' | 'primary' | 'workspace' }) {
  const [open, setOpen] = useState(false), root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus();
    const dismiss = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) {
        setOpen(false);
        if (variant === 'workspace') trigger.current?.focus();
      }
    };
    document.addEventListener('mousedown', dismiss);
    return () => document.removeEventListener('mousedown', dismiss);
  }, [open, variant]);
  return <div className={`action-menu${upwards ? ' opens-up' : ''}${variant === 'primary' ? ' is-primary' : ''}${variant === 'workspace' ? ' workspace-menu' : ''}`} ref={root} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false); }} onKeyDown={event => {
    if (!open) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const buttons = Array.from(root.current!.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement), next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  }}>
    <button ref={trigger} className={variant === 'primary' ? 'primary action-menu-trigger' : variant === 'workspace' ? 'workspace-menu-trigger' : 'icon-button'} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled} onClick={() => setOpen(!open)}><Icon name={variant === 'primary' ? 'notes' : variant === 'workspace' ? 'folder' : 'more'} /><span className={variant === 'icon' ? 'sr-only' : undefined}>{label}</span>{variant !== 'icon' && <span className="action-menu-chevron" aria-hidden="true" />}</button>
    {open && <div className="action-menu-items" role="menu" id={id} aria-label={label}>{items.map(item => <button key={item.label} role="menuitem" className={item.danger ? 'danger' : undefined} disabled={item.disabled} onClick={() => { setOpen(false); trigger.current?.focus(); item.onClick(); }}>{item.icon && <Icon name={item.icon} />}{item.label}</button>)}</div>}
  </div>;
}
