import type { Ref } from 'react';
import { t } from '../../shared/i18n';
import { Icon } from './Icon';

export function BatchSelectionButton({ active, disabled, onToggle, ref }: {
  active: boolean;
  disabled: boolean;
  onToggle(): void;
  ref: Ref<HTMLButtonElement>;
}) {
  return <button type="button" ref={ref} className="icon-button batch-selection-toggle" aria-label={t('批量选择')}
    aria-pressed={active} title={active ? t('退出批量选择') : t('批量选择')} disabled={disabled} onClick={onToggle}>
    <Icon name="checkbox" />
  </button>;
}
