import { t } from '../../shared/i18n';
import { ErrorPopup } from './ErrorPopup';

export function WorkspaceMissingDialog() {
  return <ErrorPopup title={t('找不到工作区')} message={t('工作区信息已保留，请打开移动后的目录')} />;
}
