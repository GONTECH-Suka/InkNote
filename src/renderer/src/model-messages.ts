import type { Result } from '../../shared/contracts';
import { resultValue, userMessage } from './user-feedback';

const fallback = '模型操作未能完成，请稍后重试或检查模型设置。';
export function modelMessage(code: string) { return userMessage(code, fallback); }
export function modelValue<T>(result: Result<T>): T { return resultValue(result, fallback); }
export function generationWarningMessage(warning: string): string {
  const image = /^image_(\d+):\s*([\s\S]*)$/.exec(warning);
  if (image) {
    const detail = image[2] === 'unreadable' ? '图片内容无法辨认，请换用更清晰的图片后重试。' : image[2] === 'uncertain' ? '部分图片内容无法确认，请核对后再采用。' : /^[A-Z][A-Z0-9_]+$/.test(image[2]) ? userMessage(image[2], '图片的部分内容需要核对。') : image[2];
    return '图片 ' + image[1] + '：' + detail;
  }
  return userMessage(warning, '部分生成内容需要核对，请检查后再采用。');
}
