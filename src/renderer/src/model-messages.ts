import { t } from '../../shared/i18n';
import type { Result } from '../../shared/contracts';
import { resultValue, userMessage } from './user-feedback';

const fallback = '模型操作未能完成，请稍后重试或检查模型设置';
export function modelMessage(code: string) { return userMessage(code, fallback); }
export function modelValue<T>(result: Result<T>): T { return resultValue(result, fallback); }
export function generationWarningMessage(warning: string): string {
  const image = /^image_(\d+):\s*([\s\S]*)$/.exec(warning);
  if (image) {
    const [firstDetail] = image[2].trim().split(/[。；！？;!?\r\n]+|\.(?:\s+|$)/, 1);
    const detail = image[2] === 'unreadable' ? t('图片无法辨认，请更换清晰图片') : image[2] === 'uncertain' ? t('部分内容需核对') : /^[A-Z][A-Z0-9_]+$/.test(image[2]) ? userMessage(image[2], t('部分内容需核对')) : firstDetail.trim() || t('部分内容需核对');
    return t('图片 {{1}}：{{2}}', { 1: image[1], 2: detail });
  }
  return userMessage(warning, t('部分生成内容需核对'));
}
