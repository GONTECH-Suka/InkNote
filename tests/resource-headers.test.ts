import { expect, test } from 'vitest';
import { imageHeaders, rendererOrigin } from '../src/main/resource-policy';

test('image responses permit only the explicit local development origin and production has no CORS exception', () => {
  expect(imageHeaders('image/png', 'http://localhost:5173')).toMatchObject({
    'Access-Control-Allow-Origin': 'http://localhost:5173', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  expect(imageHeaders('image/png', null)).not.toHaveProperty('Access-Control-Allow-Origin');
  expect(() => rendererOrigin('https://remote.example/ui')).toThrow('DEV_RENDERER_NOT_LOCAL');
  expect(() => imageHeaders('image/png', 'https://remote.example')).toThrow('DEV_RENDERER_NOT_LOCAL');
});
