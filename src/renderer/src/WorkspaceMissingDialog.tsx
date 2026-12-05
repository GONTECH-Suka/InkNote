import { ErrorPopup } from './ErrorPopup';

export function WorkspaceMissingDialog() {
  return <ErrorPopup title="找不到工作区" message={'工作区信息已保留，请打开移动后的目录'} />;
}
