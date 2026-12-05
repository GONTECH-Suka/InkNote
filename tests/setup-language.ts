import { vi } from 'vitest';

// Existing UI assertions use the Simplified Chinese labels, including after module resets.
vi.mock(import('../src/shared/i18n'), async load => {
  const i18n = await load();
  await i18n.setLanguage('zh-CN');
  return i18n;
});
