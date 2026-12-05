import { expect, test, vi } from 'vitest';

test('i18next falls back to Chinese source keys and inserts note titles literally', async () => {
  const { t, setLanguage } = await vi.importActual<typeof import('../src/shared/i18n')>('../src/shared/i18n');
  const title = '<Draft> {{1}} $t(设置)';

  try {
    await setLanguage('en-US');
    expect(t('设置')).toBe('Settings');
    expect(t('当前笔记：{{1}}', { 1: title })).toBe(`Current Note: ${title}`);
    expect(t('新增提示：{{1}}', { 1: title })).toBe(`新增提示：${title}`);
    expect(t(' · 图片未发送')).toBe(' · Image excluded');

    await setLanguage('zh-CN');
    expect(t('设置')).toBe('设置');
    expect(t('当前笔记：{{1}}', { 1: title })).toBe(`当前笔记：${title}`);
  } finally { await setLanguage('zh-CN'); }
});
