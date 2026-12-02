import { z } from 'zod';

export const generationPurposeSchema = z.enum(['screenshot', 'answer', 'writing', 'polish']);
export type GenerationPurpose = z.infer<typeof generationPurposeSchema>;
export const defaultGenerationPurpose = (imageCount: number): GenerationPurpose => imageCount ? 'screenshot' : 'writing';
export const generationPurposes = {
  screenshot: { label: '截图解读', description: '解读截图、标注和问题', placeholder: '例如：解释圈画重点与箭头的关系' },
  answer: { label: '问题解答', description: '解释概念，分析具体问题', placeholder: '例如：解释笔记中的概念，并给一个例子' },
  writing: { label: '内容写作', description: '按你的要求撰写笔记内容', placeholder: '例如：根据笔记写一段面向初学者的介绍' },
  polish: { label: '整理润色', description: '保留原意，梳理结构与表达', placeholder: '例如：精简重复内容，保留代码与关键细节' },
} satisfies Record<GenerationPurpose, { label: string; description: string; placeholder: string }>;

export function generationInputError(purpose: GenerationPurpose, markdown: string, task: string, imageCount: number) {
  if (purpose === 'screenshot' && !imageCount) return 'GENERATION_IMAGES_REQUIRED';
  if ((purpose === 'answer' || purpose === 'writing') && !task.trim()) return 'GENERATION_TASK_REQUIRED';
  if (purpose === 'polish' && !markdown.trim()) return 'GENERATION_TEXT_REQUIRED';
  return undefined;
}
